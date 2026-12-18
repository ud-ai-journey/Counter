// "You may not do this" (as opposed to Bad, "that input is wrong"). Lives on its own so every module can throw it without importing each other in a circle.
export class Denied extends Error {
  constructor(message, status = 403, code = 'denied') { super(message); this.status = status; this.code = code; }
}
