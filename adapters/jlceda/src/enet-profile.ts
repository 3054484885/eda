import {readFileSync} from 'node:fs';

export const profile:unknown=JSON.parse(readFileSync(
  new URL('../../../knowledge/config/jlceda-enet-profile-v2.json',import.meta.url),'utf8'));
