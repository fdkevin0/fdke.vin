type DebugFn = ((...args: unknown[]) => void) & { enabled: false; extend: () => DebugFn };

const noop: DebugFn = Object.assign(() => {}, { enabled: false as const, extend: () => noop });

export default () => noop;
