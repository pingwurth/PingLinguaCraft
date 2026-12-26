/**
 * 跨端共享的输入上限常量与长度判据助手（客户端/服务端共用单源）
 *
 * 服务端领域模块（如 manualCard.ts 引 zod）不适合被客户端组件值导入——
 * 常量放这里保持客户端依赖面干净。名称类长度闸「按码点计」的口径也放这里（charCount）；
 * 检索词（SEARCH_QUERY_MAX）与仿写短句（WRITE_TEXT_MAX）两道闸仍按 UTF-16 码元计：
 * 输入框 maxLength 的 HTML 语义就是码元，这两处前后端口径本就一致，不并入。
 */

/** 仿写短句长度上限（write-check 路由 400 闸与手册页 textarea maxLength 共用） */
export const WRITE_TEXT_MAX = 600;

/**
 * 划词问侍读的引用长度下界（与上界合成「选中 2~600 字弹问侍读」）
 */
export const SELECTION_QUOTE_MIN = 2;

/**
 * 划词问侍读的引用长度上限。与 WRITE_TEXT_MAX 数值巧合相同但业务口径无关——
 * 后续单独放宽 / 收紧任一侧都不连带另一侧
 */
export const SELECTION_QUOTE_MAX = 600;

/** 检索词长度上限（/api/search 服务端 400 闸与客户端防抖归一共用单源） */
export const SEARCH_QUERY_MAX = 100;

/** 材料分页 pageSize 上限（服务端钳制闸与案头今研首页请求共用单源） */
export const MATERIAL_PAGE_MAX = 100;

/** 材料分页缺省页大小（集内列表路由缺省/非法参数回落共用单源） */
export const MATERIAL_PAGE_DEFAULT = 20;

/** 材料集名长度上限（collections 两路由清洗闸与藏经阁立卷/编辑弹窗 maxLength 共用单源） */
export const COLLECTION_NAME_MAX = 40;

/** 字幕文件体积上限（字节）：上传导入的服务端 413 闸与导入向导选文件时的前端提示共用单源 */
export const SUBTITLE_MAX_BYTES = 5 * 1024 * 1024;

/** 字幕超限提示（服务端 413 文案与导入向导选文件时的前端提示共用同一句；上限改动时文案同步） */
export const SUBTITLE_MAX_ERROR = `字幕文件超过 ${SUBTITLE_MAX_BYTES / 1024 / 1024}MB 上限`;

/**
 * 字符长度按 Unicode 码点计（名称类长度闸的服务端口径）：String.length 数的是 UTF-16 码元，
 * emoji 等非 BMP 字符会被算双倍。输入框的 maxLength 按 HTML 规范也是数码元——比服务端更严，
 * 属可接受的不对称（前端只是提前拦，不放宽）
 * @param s 待计字符串
 * @returns 码点数
 */
export function charCount(s: string): number {
  return Array.from(s).length;
}

/** 句藏分类名长度上限（favorite-categories 创建闸与句藏新建分类输入框 maxLength 共用单源） */
export const CATEGORY_NAME_MAX = 30;
