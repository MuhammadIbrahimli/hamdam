// Host-selected paths only. Planning/validation; deliberately never launches
// Windows Sandbox, writes a .wsb file, or accepts a guest command.
import { win32 } from 'node:path';

const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reject = (): never => { throw new Error('Не удалось создать изолированный план Sandbox.'); };

function canonicalLocalDirectory(path: string): string {
  if (!/^[A-Z]:\\/i.test(path) || path.length > 200 ||
      /[\x00-\x1f\x7f%<>:"|?*~\/]/u.test(path.slice(3))) reject();
  const parts = path.slice(3).split('\\');
  if (parts.some(part => !part || /[ .]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) reject();
  if (win32.normalize(path) !== path) reject();
  return path;
}

function contains(parent: string, candidate: string) {
  const p = parent.toLowerCase(), c = candidate.toLowerCase();
  return c === p || c.startsWith(p + '\\');
}

function xml(value: string) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&apos;');
}

/** Create a preview for one staging copy, never for a checkout or a host directory.
 * A native runner must still independently verify the staging directory's ACL,
 * opened identity, links and contents immediately before it can start anything.
 */
export function windowsSandboxPreview(input: {
  privateStagingParent: string; canonicalStagingCopy: string;
  protectedRoots: readonly string[]; runId: string;
}) {
  if (!runIdPattern.test(input.runId) || !input.protectedRoots.length) reject();
  const parent = canonicalLocalDirectory(input.privateStagingParent);
  const copy = canonicalLocalDirectory(input.canonicalStagingCopy);
  if (copy.toLowerCase() !== win32.join(parent, 'run-' + input.runId).toLowerCase()) reject();
  for (const item of input.protectedRoots) {
    // A protected drive root makes staging on that drive unavailable.
    const root = /^[a-z]:\\$/i.test(item) ? item.slice(0, 2) : canonicalLocalDirectory(item);
    if (contains(root, parent) || contains(parent, root)) reject();
  }
  // No remote account data, environment variables, command, or writable host
  // results. Guest teardown and resource limits are runtime acceptance gates.
  return [
    '<Configuration>',
    '  <vGPU>Disable</vGPU>',
    '  <Networking>Disable</Networking>',
    '  <AudioInput>Disable</AudioInput>',
    '  <VideoInput>Disable</VideoInput>',
    '  <ProtectedClient>Enable</ProtectedClient>',
    '  <PrinterRedirection>Disable</PrinterRedirection>',
    '  <ClipboardRedirection>Disable</ClipboardRedirection>',
    '  <MemoryInMB>4096</MemoryInMB>',
    '  <MappedFolders>',
    '    <MappedFolder>',
    '      <HostFolder>' + xml(copy) + '</HostFolder>',
    '      <SandboxFolder>C:\\HamdamInput</SandboxFolder>',
    '      <ReadOnly>true</ReadOnly>',
    '    </MappedFolder>',
    '  </MappedFolders>',
    '</Configuration>',
    '',
  ].join('\r\n');
}
