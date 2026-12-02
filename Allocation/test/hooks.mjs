// Test helper: replaces src/lib/supabase.ts (needs Vite's import.meta.env) with a stub so db.ts runs in plain Node using its localStorage store.
export async function resolve(specifier, context, nextResolve) {
  if (/\/supabase\.ts$/.test(specifier)) return { url: new URL("./supabase-stub.ts", import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
