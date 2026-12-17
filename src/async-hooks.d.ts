// nodejs_compat provides node:async_hooks at runtime. The Workers type bundle
// does not ship a declaration for it, and this file only exists so tsc accepts
// the AsyncLocalStorage import in src/autoreview.ts.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}
