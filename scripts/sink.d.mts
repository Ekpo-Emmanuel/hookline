export declare const CONTROL_HEADER: string;
export declare const CONTROL_VALUE: string;

export interface SinkState {
  mode: 'succeed' | 'fail';
  received: number;
  recent: { at: string; method: string; deliveryId: string; bytes: number; answered: number }[];
}

export declare function startSink(options?: {
  host?: string;
  deliveryPort?: number;
  controlPort?: number;
  publishedControlPort?: number;
}): Promise<{
  state: SinkState;
  ports: { delivery: number; control: number };
  stop(): Promise<unknown>;
}>;
