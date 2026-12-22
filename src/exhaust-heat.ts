// Plan 034. One accumulator per receiving world. The host owns the
// setHeatPower input on these nodes, including the zero after a pulse.
import type { CommandBatch } from './commands.ts';

export const heatEvery=6; // core/src/heat.rs, HEAT_EVERY
export const availablePerKg=1.5e6; // Trial heat available per kg of exhaust, J/kg.

export class ExhaustHeat {
  readonly pending:Float64Array;
  private powered:number[]=[];

  constructor(nodes:number) {
    this.pending=new Float64Array(nodes);
  }

  // setHeatPower persists. Average even a one-step pulse over the
  // exact interval the solver integrates, then explicitly clear it.
  send(b:CommandBatch,step:number) {
    if (this.powered.length) {
      for (const i of this.powered) b.setHeatPower(i,0);
      this.powered.length=0;
    }
    if (step%heatEvery) return;
    this.pending.forEach((j,i)=>{
      if (!j) return;
      b.setHeatPower(i,j*60/heatEvery);
      this.powered.push(i);
    });
    this.pending.fill(0);
  }
}
