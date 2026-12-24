// "Crash the server": the request that hit it ends here, with no answer to the browser.
export class SimulatedCrash extends Error {}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
