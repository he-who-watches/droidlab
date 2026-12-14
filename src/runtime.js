export async function loadEngine() {
  if (!('Suspending' in WebAssembly)) throw Error('This browser lacks WebAssembly JSPI. On iPhone, update to iOS 27.');
  const res = await fetch('./runtime/runtime.json', { cache: 'no-cache' }).catch(() => null);
  if (!res?.ok) throw Error('The Android runtime is missing. Deploy with the included GitHub workflow.');
  const runtime = await res.json();
  return { runtime, ...(await import('./engine.js')) };
}
