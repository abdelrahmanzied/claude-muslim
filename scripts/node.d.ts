// This repo has no @types/node. Only the Node APIs used by our
// developer scripts are declared here; fetch/web globals come from lib.dom.
declare const process: { argv: string[]; exitCode?: number }
declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>
  export function mkdir(path: string, options: { recursive: true }): Promise<unknown>
  export function rename(from: string, to: string): Promise<void>
}
declare module 'node:path' {
  export function resolve(...paths: string[]): string
  export function dirname(path: string): string
  export function relative(from: string, to: string): string
}
declare module 'node:url' {
  export function pathToFileURL(path: string): URL
}
declare module 'node:test' {
  export function test(name: string, run: () => void | Promise<void>): void
}
declare module 'node:assert/strict' {
  const assert: {
    equal(actual: unknown, expected: unknown, message?: string): void
    deepEqual(actual: unknown, expected: unknown, message?: string): void
    ok(value: unknown, message?: string): void
    match(text: string, pattern: RegExp, message?: string): void
    doesNotMatch(text: string, pattern: RegExp, message?: string): void
    throws(run: () => unknown, expected?: RegExp): void
  }
  export default assert
}
