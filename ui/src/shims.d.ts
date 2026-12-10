// The UI imports only *types* from ../../src, but typechecking that file also visits worker-only
// code that mentions the Workers `Ai` binding type. This keeps the UI project free of worker typings.
declare type Ai = any;
