/**
 * 滚动定位小工具（精读双语列表与语流瀑布共用）
 */

/**
 * 把元素滚到滚动容器的垂直居中（容器内 scrollTo）
 *
 * 不用 scrollIntoView：它会连滚所有可滚祖先，容器内滚不到位时把整页顶起。
 * 用 rect 差值而不是 offsetTop：后者依赖「容器恰好是元素的 offsetParent」，中间层
 * 一旦加定位类就会静默偏掉。
 * @param container 滚动容器
 * @param el        目标元素
 */
export function scrollWithinToCenter(container: HTMLElement, el: HTMLElement): void {
  const delta =
    el.getBoundingClientRect().top - container.getBoundingClientRect().top - (container.clientHeight - el.clientHeight) / 2;
  container.scrollTo({ top: container.scrollTop + delta, behavior: 'smooth' });
}
