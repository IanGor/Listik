type Contact = { id: number; x: number; y: number; time: number };
type Sample = Pick<Contact, 'y' | 'time'>;

const TAP_SLOP = 12;
const VELOCITY_WINDOW = 80;
const MAX_SCROLL_SPEED = 2.5;

function isTap(start: Contact, current: Contact) {
  return Math.max(Math.abs(start.x - current.x), Math.abs(start.y - current.y)) <= TAP_SLOP;
}

export class NotebookTouch {
  private contacts = new Map<number, number>();
  private tap?: Contact;
  private samples: Sample[] = [];
  private coast?: { velocity: number; movedAt: number };
  private blocked = false;

  get active() { return this.contacts.size > 0; }

  block() {
    this.blocked = this.contacts.size > 0;
    this.tap = undefined;
    this.samples = [];
    this.coast = undefined;
  }

  private midpoint() {
    return [...this.contacts.values()].reduce((sum, y) => sum + y, 0) / 2;
  }

  private resetPair(time: number) {
    this.samples = !this.blocked && this.contacts.size === 2 ? [{ y: this.midpoint(), time }] : [];
  }

  start(contact: Contact, blocked: boolean) {
    this.contacts.set(contact.id, contact.y);
    if (blocked) this.block();
    this.tap = !this.blocked && this.contacts.size === 1 ? contact : undefined;
    this.coast = undefined;
    this.resetPair(contact.time);
  }

  move(contact: Contact) {
    if (!this.contacts.has(contact.id)) return 0;
    this.contacts.set(contact.id, contact.y);
    if (this.tap && !isTap(this.tap, contact)) this.tap = undefined;
    const previous = this.samples.at(-1);
    if (!previous) return 0;

    const y = this.midpoint();
    if (y === previous.y) return 0;
    this.samples.push({ y, time: contact.time });
    while (this.samples.length > 2 && this.samples[1].time < contact.time - VELOCITY_WINDOW) {
      this.samples.shift();
    }
    return previous.y - y;
  }

  finish(contact: Contact, cancelled: boolean) {
    if (!this.contacts.delete(contact.id)) return;
    const tap = !cancelled && this.tap?.id === contact.id && isTap(this.tap, contact);
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (last) {
      const duration = Math.max(16, Math.min(VELOCITY_WINDOW, contact.time - first.time));
      const speed = (first.y - last.y) / duration;
      this.coast = { velocity: Math.max(-MAX_SCROLL_SPEED, Math.min(MAX_SCROLL_SPEED, speed)), movedAt: last.time };
    }
    this.tap = undefined;
    if (cancelled) this.block();
    let velocity = 0;
    if (!this.contacts.size) {
      if (this.coast && contact.time - this.coast.movedAt < VELOCITY_WINDOW) velocity = this.coast.velocity;
      this.coast = undefined;
      this.blocked = false;
    }
    this.resetPair(contact.time);
    return { tap, velocity };
  }
}
