/** Runtime the translated handlers (handlers.generated.ts) run against. */
export interface StateAccess {
  get(key: string): any
  set(key: string, value: any): void
}

export interface HandlerArg {
  /** Name of the button that triggered a command (original x:Name). */
  name?: string
  /** CommandParameter of the button / value passed to a method. */
  param?: any
}

export interface HandlerCtx {
  /** View-model state (properties and fields), shared by all screens. */
  st: StateAccess
  /** Camera model flags (original CoinInfo / CommonFunc). */
  coin: Record<string, any>
  /** Command parameters (original SendCommandHelper.Instance), persistent. */
  hp: Record<string, any>
  send(command: string): Promise<void>
  sleep(ms: number): Promise<void>
  /** Raise an update event (original NotifyCenter.Send("UpdateX", value)). */
  emit(event: string, value?: any): Promise<void>
  /** Ask another view-model for a value (original NotifyCenter.Send("GetX")). */
  request(name: string, value?: any): any
  /** Read a property through its translated getter (falls back to stored state). */
  getProp(name: string): any
  /** Assign a property through its setter (may send commands). */
  setProp(name: string, value: any): Promise<void>
  /** Call a translated method. */
  call(name: string, arg?: HandlerArg): Promise<any>
  /** Show an informational message (resource key or text). */
  message(keyOrText: string): void
  /** Enable / disable a named button. */
  enable(name: string, enabled: boolean): void
}
