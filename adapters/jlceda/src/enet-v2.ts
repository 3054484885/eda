import {createHash} from 'node:crypto';
import {decodeEnetV2,type EnetV2Report} from './enet-core.js';
export {ENET_V2_PROFILE_ID,ENET_V2_MAX_BYTES,ENET_V2_MAX_DEPTH} from './enet-core.js';
export type {EnetV2PinRef,EnetV2Pin,EnetV2Component,EnetV2Graph,EnetV2Report} from './enet-core.js';

/** No host calls, property inference, cross-export merging or v1 migration. */
export function normalizeEnetV2(sourceText:string):EnetV2Report {
  return parseEnetV2Document(sourceText).report;
}

/** Keep the validated document available for project and rule comparisons, outside the persisted report. */
export function parseEnetV2Document(sourceText:string):{report:EnetV2Report;document:Record<string,unknown>|null} {
  if(typeof sourceText!=='string')throw new Error('ENET v2 source must be text');
  return decodeEnetV2(sourceText,Buffer.byteLength(sourceText,'utf8'),createHash('sha256').update(sourceText,'utf8').digest('hex'));
}
