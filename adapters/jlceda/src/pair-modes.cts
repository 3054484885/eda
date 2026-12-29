/** One mapping shared by CLI, coordinator, reader and offline replay. */
export const pairModes=[
  {key:true,flag:'--sealed-netlists',mode:'paired-netlists-readonly',kind:'sealed-netlists-result',state:'paired-netlists-candidate'},
  {key:'file',flag:'--sealed-netlist-file',mode:'netlist-file-readonly',kind:'sealed-netlist-file-result',state:'netlist-file-candidate'},
  {key:'pins',flag:'--sealed-instance-pins',mode:'instance-pins-readonly',kind:'sealed-instance-pins-result',state:'instance-pins-candidate'},
  {key:'census',flag:'--sealed-census',mode:'census-readonly',kind:'sealed-census-result',state:'census-candidate'},
  {key:'bindings',flag:'--sealed-bindings',mode:'source-bindings-readonly',kind:'sealed-bindings-result',state:'source-bindings-observed'},
  {key:'placement',flag:'--sealed-placement',mode:'source-placement-readonly',kind:'sealed-placement-result',state:'source-placement-observed'},
  {key:'units',flag:'--sealed-unit-pins',mode:'source-unit-pins-readonly',kind:'sealed-unit-pins-result',state:'source-unit-pins-observed'},
  {key:'ipc',flag:'--sealed-ipc',mode:'pcb-ipc-readonly',kind:'sealed-pcb-ipc-result',state:'pcb-ipc-observed'},
] as const;
export type PairMode=false|typeof pairModes[number]['key'];
export const pairSpec=(key?:PairMode)=>pairModes.find(m=>m.key===key);
