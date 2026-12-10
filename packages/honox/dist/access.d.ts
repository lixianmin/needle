/**
 * 访问日志行的统一 `msg`：日志解析器按这个值认访问日志行，改它等于改对外契约。
 *
 * 只能作为字符串参数传给 logger，不能写成对象里的 `msg` 键——`@needle/logo` 把
 * `msg` 当信封保留字段，对象里的同名键会被丢掉。
 */
export declare const ACCESS_MSG = "http.access";
//# sourceMappingURL=access.d.ts.map