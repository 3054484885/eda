// Public IPC controls in a simulated browser. Source, capture and bundle bytes stay in memory.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, webcrypto} from 'node:crypto';
import {runInNewContext} from 'node:vm';

const root = new URL('../../../', import.meta.url);
const release = 'a54a4930bf2eb9ae32f6b4bb784ceb579439a1ee';
const extensionSha = 'b68fa7311379f4b15edd1533c119ab3f0e752e5db0bac9d87fa3ac24510c6905';
const raw = 'https://raw.githubusercontent.com/';
const series = raw + 'Reagan17-hub/doraemon/b62adab65c6faadff7d64d5450adc959d1a04b8f/examples/serieslab/';
const pwm = raw + 'gridinwork/PWM_FOR_DC_Motor/6b2f50fa164038d3acf9d8d4f76538890e4dc7d0/hardware/checks/';
const sources = {
  'combined.ipc': [series + 'combined.ipc', 'c0c008cbca3a80be8bff65bd7d3b6d6ca418cddb645be80bed24040888e0b44d'],
  'combined.json': [series + 'combined.json', 'e49634c73f210053e1bc6651db6e82431f5cc3f61d7c13953e6c1fc6174a0ce0'],
  'near.ipc': [series + 'near.ipc', 'e277cbd876e95ca7e16463bb4a7e5cf7b9474ff1f7b6986734d4b9d12c5af08f'],
  'near.json': [series + 'near.json', 'ff91c061900aea0a0cf26a7958021d5a02e398cfce28195352ed33011743b0f0'],
  'pwm.ipc': [pwm + 'PCB_PWM_v1n.ipc', 'bc88238a7413c421f08f97a36b12e689940eb0c61715f40adbf20486786bddd4'],
  'pwm.json': [pwm + 'pcb_state.json', '4ca76e4bdba521eabc609cc894b32abf4044966594a48d579db34f53575823e3'],
};

function python(script, input, timeout = 10000) {
  return execFileSync('python', ['-B', '-c', script], {
    cwd: root, input, timeout, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, windowsHide: true,
  });
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const packageBytes = execFileSync('git', ['show', release + ':distributions/eda-online-context-probe.eext'],
  {cwd: root, windowsHide: true});
assert.equal(sha(packageBytes), extensionSha, 'Need the fixed release .eext');
const bundle = python('import io,sys,zipfile; sys.stdout.buffer.write(' +
  "zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('dist/index.js'))", packageBytes);

// Sequential retrieval avoids transient throttling. A socket timeout and subprocess deadline bound retries.
const fetcher = `
import base64, json, sys, time
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

limit = 512 * 1024
blobs = {}
for name, url in json.load(sys.stdin).items():
    for attempt in range(3):
        try:
            with urlopen(url, timeout=10) as response:
                data = response.read(limit + 1)
            break
        except HTTPError as error:
            error.close()
            if error.code not in (429, 502, 503, 504) or attempt == 2:
                raise
        except (URLError, ConnectionError, TimeoutError):
            if attempt == 2:
                raise
        time.sleep(0.5 * (attempt + 1))
    if len(data) > limit:
        raise ValueError(f'Public sample {name} exceeds byte budget')
    blobs[name] = base64.b64encode(data).decode('ascii')
print(json.dumps(blobs))
`;
const addresses = Object.fromEntries(Object.entries(sources).map(([name, [url]]) => [name, url]));
const retrieved = JSON.parse(python(fetcher, JSON.stringify(addresses), 90000));
const samples = Object.fromEntries(Object.entries(sources).map(([name, [, expected]]) => {
  const bytes = Buffer.from(retrieved[name], 'base64');
  assert.equal(sha(bytes), expected, `Public sample changed: ${name}`);
  return [name, bytes];
}));

function componentGetters(pads) {
  return Array.from(Map.groupBy(pads, pad => pad.ref), ([ref, rows], index) => {
    const id = `comp-${index}`;
    const pads = rows.map((pad, index) => ({
      getState_PrimitiveType: () => 'ComponentPad',
      getState_PrimitiveId: () => `pad-${index}`,
      getState_ParentComponentPrimitiveId: () => id,
      getState_PadNumber: () => String(pad.pin),
      getState_Net: () => pad.net,
      getState_X: () => pad.x,
      getState_Y: () => pad.y,
    }));
    return {
      getState_PrimitiveType: () => 'Component', getState_PrimitiveId: () => id,
      getState_UniqueId: () => id, getState_Designator: () => ref,
      getState_Component: () => undefined, getState_Footprint: () => undefined,
      getAllPins: () => pads,
    };
  });
}

const checkCapture = "import json,sys;sys.path.insert(0,'scripts');" +
  'from ipc_pad_capture import inspect_ipc_pad_capture;' +
  'print(json.dumps(inspect_ipc_pad_capture(sys.stdin.buffer.read())))';
async function replay(name, finalName, expectedBlockers) {
  const snapshot = JSON.parse(samples[name + '.json']);
  const isPwm = name === 'pwm';
  const pads = isPwm
    ? snapshot.comps.flatMap(part => part.pads.map(([pin, net, x, y]) => ({ref: part.des, pin, net, x, y})))
    : snapshot.layoutEvidence.pads.map(pad => ({
      ref: pad.ref, pin: pad.pin, net: pad.net, x: Number(pad.x_mm) / 0.0254, y: Number(pad.y_mm) / 0.0254,
    }));
  const parts = componentGetters(pads);
  const project = 'public-fixture';
  const pcb = snapshot.layoutEvidence?.pcbUuid ?? 'pwm-pcb';
  const messages = [];
  const reads = [];
  let pcbExports = 0;
  const eda = {
    sys_Environment: {isClient: () => false},
    dmt_Project: {getCurrentProjectInfo: () => ({uuid: project})},
    dmt_SelectControl: {getCurrentDocumentInfo: () => ({
      parentProjectUuid: project, uuid: pcb, documentType: 3, tabId: 'simulated-tab',
    })},
    dmt_Pcb: {getCurrentPcbInfo: () => ({parentProjectUuid: project, uuid: pcb, itemType: 'PCB'})},
    pcb_PrimitiveComponent: {getAll() { reads.push('pads'); return parts; }},
    pcb_ManufactureData: {getIpcD356AFile() {
      reads.push('ipc');
      const suffix = pcbExports++ === 0 ? name : finalName;
      return new File([samples[suffix + '.ipc']], 'sample.ipc');
    }},
    sys_Dialog: {showInformationMessage: message => messages.push(message)},
    get sys_FileSystem() { throw new Error('Unexpected file system access'); },
  };
  const host = {eda, crypto: webcrypto, performance, setTimeout, clearTimeout, Blob, File, ArrayBuffer, TextDecoder, TextEncoder, btoa};
  runInNewContext(bundle, host, {timeout: 1000});
  const receipt = await host.edaEsbuildExportName.probeOnlinePrivateIpcPads();
  assert.equal(receipt.state, 'ipc-pad-candidate', receipt.reason);
  assert.deepEqual(reads, ['ipc', 'pads', 'pads', 'ipc']);
  assert.equal(messages.length, 1);
  const report = JSON.parse(python(checkCapture, messages[0]));
  const {comparison, state, blockers, ipc_coverage, ipc_noncomment_body} = report;
  const {
    unique_pairs, equal_named_nets, unresolved_nets, outside_component_scope,
    pcb_only_keys, ipc_only_keys, relative_positions,
  } = comparison;
  assert.equal(state, expectedBlockers.length ? 'blocked' : 'candidate-checked');
  assert.deepEqual(blockers, expectedBlockers);
  assert.equal(ipc_noncomment_body, finalName === name ? 'same' : 'different');
  assert.equal(report.ipc_before.sha256, sources[name + '.ipc'][1]);
  assert.equal(report.ipc_after.sha256, sources[finalName + '.ipc'][1]);
  assert.deepEqual([unique_pairs, equal_named_nets, unresolved_nets, outside_component_scope, pcb_only_keys, ipc_only_keys],
    isPwm ? [449, 390, 59, 732, 2, 2] : [24, 22, 2, 2, 0, 0]);
  assert.deepEqual(relative_positions, {
    state: 'relative-position-candidate', points: unique_pairs, tolerance_ipc_units: 1,
    matching_orientations: [{x_sign: 1, y_sign: 1}],
  });
  assert.deepEqual([report.common_revision, report.design_wide_coverage, report.physical_mapping, report.engineering_verified],
    ['unknown', 'unverified', 'not-verified', false]);
  if (isPwm) {
    assert.deepEqual([ipc_coverage.state, ipc_coverage.location_records, ipc_coverage.unsupported_records], ['partial', 1183, 438]);
    assert.deepEqual(comparison.address_samples.pcb_only_keys, [
      {occurrences: 1, pad_rows: [417]}, {occurrences: 1, pad_rows: [418]},
    ]);
    assert.deepEqual(comparison.address_samples.ipc_only_keys, [
      {occurrences: 1, ipc_lines: [370]}, {occurrences: 1, ipc_lines: [371]},
    ]);
  }
  return {
    name, final_ipc: finalName, state, blockers, ipc_coverage, unique_pairs, equal_named_nets, unresolved_nets,
    outside_component_scope, pcb_only_keys, ipc_only_keys, relative_positions, address_samples: comparison.address_samples,
  };
}

const cases = [
  await replay('combined', 'combined', []),
  await replay('near', 'near', []),
  await replay('combined', 'near', ['ipc-noncomment-records-changed']),
  await replay('pwm', 'pwm', ['pcb_only_keys', 'ipc_only_keys']),
];
console.log(JSON.stringify({
  schema_version: 1, kind: 'm41-online-ipc-public-replay',
  extension: {commit: release, sha256: extensionSha, bytes: packageBytes.length},
  inputs: Object.fromEntries(Object.entries(sources).map(([name, [url, sha256]]) => [
    name, {url, sha256, bytes: samples[name].length},
  ])),
  simulated_getters: true, online_host_tested: false, engineering_verified: false, cases,
}));
