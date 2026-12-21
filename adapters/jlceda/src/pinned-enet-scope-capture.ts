import {captureActiveEnetScope} from './active-enet-scope-capture.js';
import {buildDocumentOpenScript} from './document-open-script.cjs';

type Run = Parameters<typeof captureActiveEnetScope>[1];
type Controls = Parameters<typeof captureActiveEnetScope>[2];
type PinnedInvoke = (script:string, limits:Readonly<{maxResultBytes:number;deadlineMs:number}>) =>
  Promise<{invocation_id:string;response:unknown}>;
const openLimits = Object.freeze({maxResultBytes:4096,deadlineMs:10_000});
// The SDK allows 4 MiB of bytes; leave room for the Base64 and JSON envelope.
const exportLimits = Object.freeze({maxResultBytes:4 * Math.ceil((4 * 1024 * 1024) / 3) + 16_384,deadlineMs:35_000});

/** Bridge fixed document selection and SDK export to one already verified host.
 * The invoker must pin the actual host and check reply size, sender, deadline and
 * invocation identity. This bridge neither starts nor verifies a host session.
 * A transport lacking those guarantees is not a valid invoker. */
export async function capturePinnedEnetScope(root:string, run:Run, controls:Controls, invoke:PinnedInvoke) {
  const request = structuredClone(run);
  const expected = structuredClone(controls);
  if (typeof invoke !== 'function' || !/^[0-9a-f]{64}$/u.test(request?.project_uuid) ||
      !Array.isArray(expected) || expected.some(c => typeof c?.document_uuid !== 'string' ||
        !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/u.test(c.document_uuid)))
    throw Error('Invalid pinned ENET scope identity');
  const seen = new Set<string>();
  const call = async (script:string, limits:Parameters<PinnedInvoke>[1]) => {
    const reply = structuredClone(await invoke(script,limits));
    const id = reply?.invocation_id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/iu.test(id) || seen.has(id.toLowerCase()))
      throw Error('Invalid or repeated pinned host invocation');
    seen.add(id.toLowerCase());
    return reply;
  };
  const activations: Array<{document_uuid:string;tab_id:string;invocation_id:string}> = [];
  const capture = await captureActiveEnetScope(root,request,expected,{
    async activate({side,project_uuid,document_uuid}) {
      const type = side === 'schematic' ? 1 : 3;
      const {invocation_id,response} = await call(buildDocumentOpenScript(project_uuid,document_uuid,type),openLimits);
      const result = response as {uuid?:unknown;project?:unknown;type?:unknown;tab?:unknown} | null;
      if (result?.uuid !== document_uuid || result.project !== project_uuid || result.type !== type || typeof result.tab !== 'string')
        throw Error('Pinned host returned an unexpected document identity');
      activations.push({document_uuid,tab_id:result.tab,invocation_id});
      return result.tab;
    },
    invoke: script => call(script,exportLimits),
  });
  return {...capture,activations};
}
