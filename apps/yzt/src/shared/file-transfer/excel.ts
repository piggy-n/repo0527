/** Excel 导入的文件选择框接受的类型 */
export const EXCEL_ACCEPT = '.xlsx,.xls';

/** 只校验扩展名和空文件，不合格时返回原因；大小、表头交给后端 */
export function validateExcelFile(file: Pick<File, 'name' | 'size'>): string {
  if (!/\.(xlsx|xls)$/i.test(file.name)) {
    return '请选择 .xlsx 或 .xls 文件';
  }
  return file.size > 0 ? '' : '文件为空，请重新选择';
}
