const tests = [];
export const test = (name, fn) => tests.push([name, fn]);
export function ok(value, message = "expected a true value") { if (!value) throw new Error(message); }
export function equal(actual, expected, message = "") {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}\n  got      ${a}\n  expected ${b}`);
}
export async function rejects(promise, check) {
  try { await promise; } catch (e) { if (check && !check(e)) throw new Error(`wrong error: ${e.message}`); return; }
  throw new Error("expected an error");
}
export async function run(out) {
  let failed = 0;
  for (const [name, fn] of tests) {
    let error;
    try { await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error("timed out")), 15000))]); } catch (e) { error = e; failed++; }
    const line = document.createElement("div");
    line.textContent = error ? `FAIL ${name}\n     ${error.message}\n${String(error.stack).split("\n").slice(1, 4).join("\n")}` : `ok   ${name}`;
    out.append(line);
  }
  const end = document.createElement("div");
  end.id = "result";
  end.textContent = `RESULT ${tests.length - failed} passed, ${failed} failed`;
  out.append(end);
}
