import { type CameraState, CameraModel } from '../camera/camera-model';
import { SceneContentModel } from '../scene/scene-content-model';
import { SelectionModel } from '../selection/selection-model';
import { StyleModel, type StyleRoot } from '../style/style-model';
import { ToolModel } from '../tool/tool-model';

export interface MapSessionOptions<G extends string> {
  /** 样式分组的叠放顺序，从下到上 */
  readonly groups: readonly G[];
  readonly root?: StyleRoot;
  /** MapLibre 引擎的三维模型层的上限：这个分组及以上永远画在模型上面，运行时的插槽只能在它以下（见 StyleModelOptions） */
  readonly sceneBelow?: G;
  /** 业务区划裁剪从这个分组开始：这个分组之前的底图保留不被裁剪（见 StyleModelOptions） */
  readonly clipFrom?: G;
  readonly camera: CameraState;
}

/** 地图会话：二维和三维共同的唯一真相源（ADR 0020）；样式、相机、工具、选择、三维内容各自发出事件（ADR 0022 第 6 条） */
export class MapSession<const G extends string> implements Disposable {
  readonly style: StyleModel<G>;
  readonly camera: CameraModel;
  /** 当前工具（ADR 0034） */
  readonly tool: ToolModel;
  /** 选中的要素（ADR 0022 第 6 条、ADR 0047 第 4 节） */
  readonly selection: SelectionModel;
  /** 三维独有的内容（ADR 0081）：二维视图不读 */
  readonly scene: SceneContentModel;
  readonly #stack: DisposableStack;

  constructor({ groups, root, sceneBelow, clipFrom, camera }: MapSessionOptions<G>) {
    // 构造中途抛错时，已创建的部分随 using 释放；成功后用 move 把所有权转给实例
    using stack = new DisposableStack();
    this.style = stack.use(new StyleModel({ groups, root, sceneBelow, clipFrom }));
    this.camera = stack.use(new CameraModel(camera));
    this.tool = stack.use(new ToolModel());
    this.selection = stack.use(new SelectionModel());
    this.scene = stack.use(new SceneContentModel());
    this.#stack = stack.move();
  }

  /** 按创建的相反顺序释放各部分 */
  [Symbol.dispose](): void {
    this.#stack.dispose();
  }
}
