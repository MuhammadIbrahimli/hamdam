import { expect, it } from 'vitest';
import { windowsSandboxPreview } from '../src/code/windows-sandbox-preview.ts';

const runId='4f5d6e70-485a-48a8-a939-21795afa175a';
const base={
  runId,
  privateStagingParent: 'D:\\Hamdam & staging',
  canonicalStagingCopy: 'D:\\Hamdam & staging\\run-' + runId,
  protectedRoots: ['C:\\Users\\Demo\\my project','D:\\Other project'],
};

it('produces only a read-only copy mapping, with no network, redirection or launch command', () => {
  const cfg=windowsSandboxPreview(base);
  expect(cfg.match(/<MappedFolder>/g)).toHaveLength(1);
  expect(cfg).toContain('<HostFolder>D:\\Hamdam &amp; staging\\run-'+runId+'</HostFolder>');
  expect(cfg).toContain('<ReadOnly>true</ReadOnly>');
  expect(cfg).toContain('<ProtectedClient>Enable</ProtectedClient>');
  for(const flag of ['Networking','vGPU','AudioInput','VideoInput','ClipboardRedirection','PrinterRedirection']){
    expect(cfg).toContain('<'+flag+'>Disable</'+flag+'>');
  }
  expect(cfg).not.toContain('LogonCommand');
  expect(cfg).not.toContain('my project');
});

it('refuses host projects, missing policy, invalid IDs, shares, traversal and environment expansion', () => {
  for(const variant of [
    {canonicalStagingCopy:'C:\\Users\\Demo\\my project'},
    {protectedRoots:[]},
    {runId:'anything'},
    {privateStagingParent:'\\\\server\\share'},
    {privateStagingParent:'D:\\test\\..\\real'},
    {privateStagingParent:'D:\\%TEMP%'},
    {privateStagingParent:'D:\\temp:stream'},
    {protectedRoots:['D:\\']},
    {protectedRoots:['d:\\HAMDAM & STAGING\\project']},
  ]) expect(()=>windowsSandboxPreview({...base,...variant})).toThrow();
});
