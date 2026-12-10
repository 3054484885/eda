/** Explicit unique-record observation including retained empty-payload tombstones. No replay. */
import {inspectNativeStaticArchiveVersion,NATIVE_STATIC_V2_LIMITS} from './native-static-archive-v2.js';
export type {NativeStaticV3Record,NativeStaticV3Document,NativeStaticV3Report} from './native-static-archive-v2.js';
export const NATIVE_STATIC_V3_PROFILE_ID='jlceda-native-static-archive-v3';
export const NATIVE_STATIC_V3_LIMITS=NATIVE_STATIC_V2_LIMITS;
export function inspectNativeStaticArchiveV3(source:string){return inspectNativeStaticArchiveVersion(source,3);}
