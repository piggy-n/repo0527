import type { LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { CustomLayerInterface } from 'maplibre-gl';

// 业务图层区划裁剪（ADR 0199）：用 GPU 显存快照 + MapLibre 原生掩码图层硬件混合，只裁业务图层、保留底图与顶层注记。
// 1. capture-base 插在底图末尾之后、所有业务/模型/卷帘图层之前，将纯底图拷贝到显存纹理 baseTex
// 2. capture-scene 插在掩码图层之前，将"底图 + 业务层"拷贝到 sceneTex 并清空颜色缓冲（带地形时同步清深度缓冲，
//    避免区划内 3D 拉伸或模型深度挡住紧接着画的贴地掩码）
// 3. 原生掩码图层（带 mx:clip-mask 的 fill 图层）绘制区划本体，自动兼容 2D、3D Globe 球面细分与 3D 地形贴地，
//    使主画布 Alpha 通道成为区划掩码（区划内 1，区划外 0）
// 4. composite 插在掩码图层之后，利用 DST_ALPHA 硬件混合两遍全屏大三角形合成 mix(baseTex, sceneTex, mask)

/** 图层 metadata 里区划裁剪掩码层的键：值为 true 时作为业务图层裁剪掩码 */
export const CLIP_MASK_METADATA_KEY = 'mx:clip-mask';

/** 适配器自己加的区划裁剪合成图层 ID 的前缀：不在会话的样式里 */
export const REGION_CLIP_LAYER_PREFIX = 'mx-region-clip-';

const CAPTURE_BASE_ID = `${REGION_CLIP_LAYER_PREFIX}capture-base`;
const CAPTURE_SCENE_ID = `${REGION_CLIP_LAYER_PREFIX}capture-scene`;
const COMPOSITE_ID = `${REGION_CLIP_LAYER_PREFIX}composite`;

const VERTEX_SHADER = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D u_tex;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  fragColor = texture(u_tex, v_uv);
}`;

/** 这个图层是不是用于区划裁剪的原生掩码图层 */
export function isClipMaskLayer(layer: Pick<LayerSpecification, 'metadata'>): boolean {
  const { metadata } = layer;
  if (typeof metadata !== 'object' || metadata === null || !(CLIP_MASK_METADATA_KEY in metadata)) {
    return false;
  }
  return (metadata as Record<string, unknown>)[CLIP_MASK_METADATA_KEY] === true;
}

/** 三个合成自定义图层的插入位置（beforeId，undefined 表示最上面） */
export interface RegionClipPlacement {
  readonly captureBaseBefore: string | undefined;
  readonly captureSceneBefore: string;
  readonly compositeBefore: string | undefined;
}

/**
 * 按地图上现在的图层顺序（从下到上，不含本适配器自己的裁剪图层）计算三个合成层的插入点：
 * - capture-base 在 clipAfter 紧后面（没有 clipAfter 或不在掩码层之下时在最底层）
 * - capture-scene 紧贴在 maskId 之前
 * - composite 紧贴在 maskId 之后
 */
export function regionClipPlacement(
  order: readonly string[],
  maskId: string,
  clipAfter: string | undefined
): RegionClipPlacement | null {
  const base = order.filter(id => !id.startsWith(REGION_CLIP_LAYER_PREFIX));
  const maskIndex = base.indexOf(maskId);
  if (maskIndex === -1) {
    return null;
  }
  const baseIndex = clipAfter === undefined ? -1 : base.indexOf(clipAfter);
  const captureBaseBefore = baseIndex >= 0 && baseIndex < maskIndex ? base[baseIndex + 1] : base[0];
  return {
    captureBaseBefore,
    captureSceneBefore: maskId,
    compositeBefore: base[maskIndex + 1]
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('无法创建区划裁剪着色器');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '未知编译错误';
    gl.deleteShader(shader);
    throw new Error(`区划裁剪着色器编译失败：${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  let fragment: WebGLShader | null = null;
  let program: WebGLProgram | null = null;
  try {
    fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    program = gl.createProgram();
    if (!program) {
      throw new Error('无法创建区划裁剪着色器程序');
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? '未知链接错误';
      throw new Error(`区划裁剪着色器程序链接失败：${log}`);
    }
    return program;
  } catch (error) {
    if (program) {
      gl.deleteProgram(program);
    }
    throw error;
  } finally {
    gl.deleteShader(vertex);
    if (fragment) {
      gl.deleteShader(fragment);
    }
  }
}

function allocateTexture(
  gl: WebGL2RenderingContext,
  existing: WebGLTexture | null,
  width: number,
  height: number
): WebGLTexture {
  const texture = existing ?? gl.createTexture();
  if (!texture) {
    throw new Error('无法创建区划裁剪纹理');
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  return texture;
}

/** 共享的 WebGL2 纹理、着色器与绘制状态：由三个合成层共同调用，撤下或上下文丢失时释放 */
class GpuClipPipeline {
  readonly #onError: (error: unknown) => void;
  readonly #clearDepth: () => boolean;
  #gl: WebGL2RenderingContext | null = null;
  #baseTexture: WebGLTexture | null = null;
  #sceneTexture: WebGLTexture | null = null;
  #program: WebGLProgram | null = null;
  #texLocation: WebGLUniformLocation | null = null;
  #vao: WebGLVertexArrayObject | null = null;
  #width = 0;
  #height = 0;
  #suspended = false;
  #failing = false;
  #capturedBase = false;
  #capturedScene = false;

  constructor(clearDepth: () => boolean, onError: (error: unknown) => void) {
    this.#clearDepth = clearDepth;
    this.#onError = onError;
  }

  setSuspended(suspended: boolean): void {
    this.#suspended = suspended;
  }

  captureBase(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.#capturedBase = false;
    this.#capturedScene = false;
    if (this.#suspended || !this.#isUsable(gl)) {
      return;
    }
    this.#guard(() => {
      this.#ensure(gl);
      if (!this.#baseTexture) {
        return;
      }
      gl.disable(gl.SCISSOR_TEST);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.#baseTexture);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.#width, this.#height);
      this.#capturedBase = true;
    });
  }

  captureScene(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.#capturedScene = false;
    if (this.#suspended || !this.#capturedBase || !this.#isUsable(gl)) {
      return;
    }
    this.#guard(() => {
      this.#ensure(gl);
      if (!this.#sceneTexture) {
        return;
      }
      gl.disable(gl.SCISSOR_TEST);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.#sceneTexture);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.#width, this.#height);
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 0);
      if (this.#clearDepth()) {
        gl.depthMask(true);
        gl.clearDepth(1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      } else {
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      this.#capturedScene = true;
    });
  }

  composite(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const ready = this.#capturedBase && this.#capturedScene;
    this.#capturedBase = false;
    this.#capturedScene = false;
    if (this.#suspended || !ready || !this.#isUsable(gl)) {
      return;
    }
    this.#guard(() => {
      if (!this.#program || !this.#vao || !this.#baseTexture || !this.#sceneTexture) {
        return;
      }
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.CULL_FACE);
      gl.viewport(0, 0, this.#width, this.#height);
      gl.useProgram(this.#program);
      gl.bindVertexArray(this.#vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(this.#texLocation, 0);

      // 第一遍：按主画布 Alpha（区划掩码 m）写入 m * scene.rgb，锁住 Alpha 通道保持 m 不变
      gl.colorMask(true, true, true, false);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.DST_ALPHA, gl.ZERO);
      gl.bindTexture(gl.TEXTURE_2D, this.#sceneTexture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // 第二遍：叠加 (1 - m) * base.rgb，Alpha 合并为 base.a + m（保留地球外透明太空）
      gl.colorMask(true, true, true, true);
      gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.ONE, gl.ONE, gl.ONE);
      gl.bindTexture(gl.TEXTURE_2D, this.#baseTexture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindVertexArray(null);
    });
  }

  /** 主动释放 GPU 资源：撤下合成层或销毁地图时调用 */
  release(gl?: WebGLRenderingContext | WebGL2RenderingContext): void {
    const target = gl ?? this.#gl;
    if (target && !target.isContextLost()) {
      if (this.#baseTexture) {
        target.deleteTexture(this.#baseTexture);
      }
      if (this.#sceneTexture) {
        target.deleteTexture(this.#sceneTexture);
      }
      if (this.#program) {
        target.deleteProgram(this.#program);
      }
      if (this.#vao && 'deleteVertexArray' in target) {
        target.deleteVertexArray(this.#vao);
      }
    }
    this.#resetHandles();
  }

  /** GL 上下文丢失：不再调用已失效的 delete，直接清掉句柄，恢复后按需重建 */
  loseContext(): void {
    this.#resetHandles();
  }

  #isUsable(gl: WebGLRenderingContext | WebGL2RenderingContext): gl is WebGL2RenderingContext {
    return typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext && !gl.isContextLost();
  }

  #ensure(gl: WebGL2RenderingContext): void {
    if (this.#gl && this.#gl !== gl) {
      this.#resetHandles();
    }
    this.#gl = gl;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    if (!this.#program) {
      this.#program = createProgram(gl);
      this.#texLocation = gl.getUniformLocation(this.#program, 'u_tex');
      this.#vao = gl.createVertexArray();
    }
    if (!this.#baseTexture || !this.#sceneTexture || this.#width !== width || this.#height !== height) {
      this.#width = width;
      this.#height = height;
      this.#baseTexture = allocateTexture(gl, this.#baseTexture, width, height);
      this.#sceneTexture = allocateTexture(gl, this.#sceneTexture, width, height);
    }
  }

  #resetHandles(): void {
    this.#gl = null;
    this.#baseTexture = null;
    this.#sceneTexture = null;
    this.#program = null;
    this.#texLocation = null;
    this.#vao = null;
    this.#width = 0;
    this.#height = 0;
    this.#capturedBase = false;
    this.#capturedScene = false;
  }

  #guard(callback: () => void): void {
    try {
      callback();
      this.#failing = false;
    } catch (error) {
      if (!this.#failing) {
        this.#failing = true;
        this.#onError(error);
      }
    }
  }
}

/** 区划裁剪用到的地图方法 */
export interface RegionClipMap {
  addLayer(layer: CustomLayerInterface, beforeId?: string): void;
  moveLayer(id: string, beforeId?: string): void;
  removeLayer(id: string): void;
  getLayersOrder(): string[];
}

// 按计算好的插入点拼出期望的完整图层顺序，用于校验是否已有其他层（如卷帘层、模型层）插错位置
function expectedOrder(base: readonly string[], placement: RegionClipPlacement): string[] {
  const result = [...base];
  const insert = (id: string, beforeId: string | undefined) => {
    const index = beforeId === undefined ? result.length : result.indexOf(beforeId);
    result.splice(index === -1 ? result.length : index, 0, id);
  };
  insert(CAPTURE_BASE_ID, placement.captureBaseBefore);
  insert(CAPTURE_SCENE_ID, placement.captureSceneBefore);
  insert(COMPOSITE_ID, placement.compositeBefore);
  return result;
}

/**
 * 区划裁剪合成层的协调器（ADR 0199）：样式里存在带 mx:clip-mask 的掩码图层时，
 * 按底图末尾与掩码图层位置自动插上三个合成自定义图层；回到全省、漫游或整体重建时撤下并释放显存
 */
export class RegionMaskClip implements Disposable {
  readonly #map: RegionClipMap;
  readonly #pipeline: GpuClipPipeline;
  #added: string[] = [];

  constructor(map: RegionClipMap, clearDepth: () => boolean, onError: (error: unknown) => void) {
    this.#map = map;
    this.#pipeline = new GpuClipPipeline(clearDepth, onError);
  }

  /** 截图省略掩码分组时临时暂停三个合成层的执行 */
  setSuspended(suspended: boolean): void {
    this.#pipeline.setSuspended(suspended);
  }

  /** 按当前图层顺序同步三个合成层；enabled 为 false 或没有掩码图层时全部撤下 */
  sync(enabled: boolean, maskId: string | undefined, clipAfter: string | undefined): void {
    const order = this.#map.getLayersOrder();
    const placement = enabled && maskId !== undefined ? regionClipPlacement(order, maskId, clipAfter) : null;
    if (!placement) {
      if (this.#added.length > 0) {
        this.clear();
      }
      return;
    }
    const base = order.filter(id => !id.startsWith(REGION_CLIP_LAYER_PREFIX));
    const expected = expectedOrder(base, placement);
    if (order.length === expected.length && order.every((id, index) => id === expected[index])) {
      return;
    }
    const orderSet = new Set(order);
    const allMounted =
      this.#added.length === 3 &&
      orderSet.has(CAPTURE_BASE_ID) &&
      orderSet.has(CAPTURE_SCENE_ID) &&
      orderSet.has(COMPOSITE_ID);
    if (allMounted) {
      // 三个合成层已在地图上：只调整图层顺序，避免销毁并重建着色器与两张全屏显存纹理
      this.#map.moveLayer(CAPTURE_BASE_ID, placement.captureBaseBefore);
      this.#map.moveLayer(CAPTURE_SCENE_ID, placement.captureSceneBefore);
      this.#map.moveLayer(COMPOSITE_ID, placement.compositeBefore);
      return;
    }
    this.clear();
    const pipeline = this.#pipeline;
    const captureBase: CustomLayerInterface = {
      id: CAPTURE_BASE_ID,
      type: 'custom',
      renderingMode: '2d',
      render: gl => pipeline.captureBase(gl)
    };
    const captureScene: CustomLayerInterface = {
      id: CAPTURE_SCENE_ID,
      type: 'custom',
      renderingMode: '2d',
      render: gl => pipeline.captureScene(gl)
    };
    const composite: CustomLayerInterface = {
      id: COMPOSITE_ID,
      type: 'custom',
      renderingMode: '2d',
      render: gl => pipeline.composite(gl),
      onRemove: (_map, gl) => pipeline.release(gl)
    };
    this.#map.addLayer(captureBase, placement.captureBaseBefore);
    this.#map.addLayer(captureScene, placement.captureSceneBefore);
    this.#map.addLayer(composite, placement.compositeBefore);
    this.#added.push(CAPTURE_BASE_ID, CAPTURE_SCENE_ID, COMPOSITE_ID);
  }

  /** 撤下全部区划裁剪合成层 */
  clear(): void {
    const order = new Set(this.#map.getLayersOrder());
    for (const id of this.#added) {
      if (order.has(id)) {
        this.#map.removeLayer(id);
      }
    }
    this.#added = [];
    this.#pipeline.release();
  }

  /** 整体重建样式以后：地图上已经没有旧图层，释放纹理并待下次 sync 重新插 */
  forget(): void {
    this.#added = [];
    this.#pipeline.release();
  }

  /** GL 上下文丢失：清掉已失效的 GPU 句柄 */
  loseContext(): void {
    this.#added = [];
    this.#pipeline.loseContext();
  }

  [Symbol.dispose](): void {
    this.#pipeline.release();
    this.#added = [];
  }
}
