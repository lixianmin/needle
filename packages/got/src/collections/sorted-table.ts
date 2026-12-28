/**
 * 按 key 有序的键值表。移植自 unicorn 的 `SortedTable<TKey, TValue>`
 * （Assets/.../Unicorn/Collections/SortedTable）。
 *
 * 为什么不直接用 Map：需要"始终按 key 有序、能按下标访问、能一次拿到整列"的
 * 场景，Map 就得每次自己排序。这里用两个并行数组（keys / values）维护顺序，
 * 查找走二分，插入时移动数组——跟 C# 原版的取舍完全一致。
 *
 * 复杂度：查找 O(log n)，插入/删除 O(n)（移动数组），按下标访问 O(1)。
 * 适合"读多写少、要顺序遍历"的数据，不适合高频插入的大表。
 */

export type Comparer<K> = (left: K, right: K) => number;

/** 默认比较：数字按大小、字符串按字典序，其余转成字符串再比。 */
export function defaultComparer<K>(left: K, right: K): number {
  const leftType = typeof left;
  const rightType = typeof right;
  // 类型不同就不能转字符串比：`1` 与 `"1"` 会被判成相等，set() 静默覆盖前一个值。
  if (leftType !== rightType) {
    return leftType < rightType ? -1 : 1;
  }

  if (leftType === "number") {
    return (left as number) - (right as number);
  }

  if (leftType === "string") {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

export class SortedTable<K, V> implements Iterable<[K, V]> {
  private _keys: K[] = [];
  private _values: V[] = [];
  private readonly _comparer: Comparer<K>;

  public constructor(comparer: Comparer<K> = defaultComparer) {
    this._comparer = comparer;
  }

  /** 条目数。 */
  public get size(): number {
    return this._keys.length;
  }

  /**
   * 二分查找。
   *
   * 找到返回下标；没找到返回 `~插入点`（等于 `-插入点 - 1`）——这是 C# 原版
   * 的做法，调用方据此知道该插到哪儿，不用再搜一遍。
   */
  private _search(key: K): number {
    let low = 0;
    let high = this._keys.length - 1;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      const order = this._comparer(this._keys[mid] as K, key);
      if (order < 0) {
        low = mid + 1;
      } else if (order > 0) {
        high = mid - 1;
      } else {
        return mid;
      }
    }

    return ~low;
  }

  /** 按下标取 key，越界返回 undefined。 */
  public keyAt(index: number): K | undefined {
    return this._keys[index];
  }

  /** 按下标取值，越界返回 undefined。 */
  public valueAt(index: number): V | undefined {
    return this._values[index];
  }

  /** 查找 key 的下标，没有返回 -1。 */
  public indexOfKey(key: K): number {
    const index = this._search(key);
    return index >= 0 ? index : -1;
  }

  public has(key: K): boolean {
    return this._search(key) >= 0;
  }

  /** 取值；key 不存在时抛错（与 C# 的索引器一致，区别于 Map.get 返回 undefined）。 */
  public get(key: K): V {
    const index = this._search(key);
    if (index < 0) {
      throw new Error(`SortedTable: key 不存在 ${String(key)}`);
    }

    return this._values[index] as V;
  }

  /** 取值；不存在返回 undefined。 */
  public tryGet(key: K): V | undefined {
    const index = this._search(key);
    return index >= 0 ? this._values[index] : undefined;
  }

  /** 插入新 key；已存在则抛错（C# 的 Add 语义）。 */
  public add(key: K, value: V): void {
    const index = this._search(key);
    if (index >= 0) {
      throw new Error(`SortedTable: key 重复 ${String(key)}`);
    }

    this.insertAt(~index, key, value);
  }

  /** 插入或覆盖（C# 的索引器 setter 语义）。 */
  public set(key: K, value: V): void {
    const index = this._search(key);
    if (index >= 0) {
      this._values[index] = value;
      return;
    }

    this.insertAt(~index, key, value);
  }

  public remove(key: K): boolean {
    const index = this._search(key);
    if (index < 0) {
      return false;
    }

    this.removeAt(index);
    return true;
  }

  public removeAt(index: number): void {
    if (index < 0 || index >= this._keys.length) {
      throw new RangeError("SortedTable: 下标越界");
    }

    this._keys.splice(index, 1);
    this._values.splice(index, 1);
  }

  /** 在指定位置插入，调用方负责保证放进去之后仍然有序。 */
  public insertAt(index: number, key: K, value: V): void {
    if (index < 0 || index > this._keys.length) {
      throw new RangeError("SortedTable: 插入位置越界");
    }

    this._keys.splice(index, 0, key);
    this._values.splice(index, 0, value);
  }

  /**
   * 先追加、最后统一 sort。
   *
   * 批量构建时比逐个 `add` 快：逐个插入每次都要移动数组，追加是 O(1)，
   * 最后一次性排序是 O(n log n)。与 C# 的 `_Append` + `_Sort` 对应。
   */
  public append(key: K, value: V): void {
    this._keys.push(key);
    this._values.push(value);
  }

  /** 把整表按 comparer 排序。`append` 之后调用。 */
  public sort(): void {
    const pairs = this._keys.map((key, index) => [key, this._values[index] as V] as [K, V]);
    pairs.sort((left, right) => this._comparer(left[0], right[0]));
    for (let i = 0; i < pairs.length; i += 1) {
      const [key, value] = pairs[i] as [K, V];
      this._keys[i] = key;
      this._values[i] = value;
    }
  }

  public clear(): void {
    this._keys.length = 0;
    this._values.length = 0;
  }

  /** key 的有序副本。拿着它遍历不会受后续增删影响。 */
  public snapshotKeys(): K[] {
    return [...this._keys];
  }

  /** value 的有序副本。 */
  public snapshotValues(): V[] {
    return [...this._values];
  }

  public *keysIter(): IterableIterator<K> {
    yield* this._keys;
  }

  public *valuesIter(): IterableIterator<V> {
    yield* this._values;
  }

  public *[Symbol.iterator](): IterableIterator<[K, V]> {
    for (let i = 0; i < this._keys.length; i += 1) {
      yield [this._keys[i] as K, this._values[i] as V];
    }
  }
}
