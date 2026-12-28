export class Command {
    _name;
    _note;
    _builtin;
    _args;
    _run;
    constructor(options) {
        this._name = options.name;
        this._note = options.note;
        this._builtin = options.builtin;
        this._args = options.args;
        this._run = options.run;
    }
    get name() {
        return this._name;
    }
    get note() {
        return this._note;
    }
    get builtin() {
        return this._builtin;
    }
    get args() {
        return this._args;
    }
    run(ctx) {
        return this._run(ctx);
    }
}
/** 服务端周期性推送的数据源。 */
export class Topic {
    _name;
    _note;
    _intervalMs;
    _read;
    constructor(options) {
        this._name = options.name;
        this._note = options.note;
        this._intervalMs = options.intervalMs;
        this._read = options.read;
    }
    get name() {
        return this._name;
    }
    get note() {
        return this._note;
    }
    get intervalMs() {
        return this._intervalMs;
    }
    read() {
        return this._read();
    }
}
