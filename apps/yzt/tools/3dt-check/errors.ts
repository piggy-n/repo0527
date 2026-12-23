/** 3DT 部署核对工具的可预期错误（参数、清单或网络不对），命令行只打印消息不打印堆栈 */
export class CheckError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CheckError';
  }
}
