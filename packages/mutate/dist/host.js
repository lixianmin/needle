/**
 * 宿主口子：包里只放判定、文案与 CLI 流程，碰外部世界的那点事从这里进。
 *
 * 三个口子对应三种事实：KV 里那把单槽锁与基线、仓里的 git 状态、台账里的条目。
 * 为什么是口子而不是包里自己连 foreman：包要同时被 foreman 与 teacher 用，
 * 两者的传输层（`webx` / fetch）与身份来源不一样；流程留在包里，传输留给宿主。
 */
/** KV 的最小面：读、写（可选 nx / ttl）、删。地址只用于回执里的排查提示。 */
export class KvPort {
    _baseUrl;
    _setUrl;
    _deleteUrl;
    _readUrl;
    _read;
    _set;
    _del;
    constructor(options) {
        this._baseUrl = options.baseUrl;
        this._setUrl = options.setUrl;
        this._deleteUrl = options.deleteUrl;
        this._readUrl = options.readUrl;
        this._read = options.read;
        this._set = options.set;
        this._del = options.del;
    }
    get baseUrl() {
        return this._baseUrl;
    }
    get setUrl() {
        return this._setUrl;
    }
    get deleteUrl() {
        return this._deleteUrl;
    }
    readUrl(key) {
        return this._readUrl(key);
    }
    read(key) {
        return this._read(key);
    }
    set(key, value, options) {
        return this._set(key, value, options);
    }
    del(key) {
        return this._del(key);
    }
}
/** 建 / 删 detached 变异 worktree 的口子；宿主决定路径，但不得是主 worktree。 */
export class WorktreePort {
    _add;
    _remove;
    constructor(options) {
        this._add = options.add;
        this._remove = options.remove;
    }
    add(root, sha) {
        return this._add(root, sha);
    }
    remove(root, path) {
        return this._remove(root, path);
    }
}
/** 台账的最小面：按去重键查、开条目、读状态、追加一轮。 */
export class LedgerPort {
    _project;
    _findByDedupe;
    _addTask;
    _statusOf;
    _appendRound;
    constructor(options) {
        this._project = options.project;
        this._findByDedupe = options.findByDedupe;
        this._addTask = options.addTask;
        this._statusOf = options.statusOf;
        this._appendRound = options.appendRound;
    }
    get project() {
        return this._project;
    }
    findByDedupe(dedupeKey) {
        return this._findByDedupe(dedupeKey);
    }
    addTask(input) {
        return this._addTask(input);
    }
    statusOf(id) {
        return this._statusOf(id);
    }
    appendRound(id, line) {
        return this._appendRound(id, line);
    }
}
