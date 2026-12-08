type Contact = { id: number; x: number; y: number; time: number };
type PairSample = { x: number; y: number; dist: number; time: number };

export type TouchDelta = {
  prevX: number;
  prevY: number;
  x: number;
  y: number;
  scale: number;
};

const TAP_SLOP = 12;
const VELOCITY_WINDOW = 80;
const MAX_SCROLL_SPEED = 2.5;
const MIN_PINCH_DISTANCE = 24;
const PINCH_SLOP = 18;

function isTap(start: Contact, current: Contact) {
  return Math.max(Math.abs(start.x - current.x), Math.abs(start.y - current.y)) <= TAP_SLOP;
}

const clampSpeed = (v: number) => Math.max(-MAX_SCROLL_SPEED, Math.min(MAX_SCROLL_SPEED, v));

export class NotebookTouch {
  private contacts = new Map<number, { x: number; y: number }>();
  private tap?: Contact;
  private samples: PairSample[] = [];
  private coast?: { vx: number; vy: number; movedAt: number };
  private blocked = false;
  private baseDist = 0;
  private pinchDist = 0;
  private pinching = false;

  get active() { return this.contacts.size > 0; }

  block() {
    this.blocked = this.contacts.size > 0;
    this.tap = undefined;
    this.samples = [];
    this.coast = undefined;
    this.pinching = false;
  }

  private pairMetrics() {
    const [a, b] = [...this.contacts.values()];
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      dist: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  private resetPair(time: number) {
    this.pinching = false;
    if (!this.blocked && this.contacts.size === 2) {
      const { x, y, dist } = this.pairMetrics();
      this.baseDist = dist;
      this.pinchDist = dist;
      this.samples = [{ x, y, dist, time }];
    } else {
      this.baseDist = 0;
      this.pinchDist = 0;
      this.samples = [];
    }
  }

  start(contact: Contact, blocked: boolean) {
    this.contacts.set(contact.id, { x: contact.x, y: contact.y });
    if (blocked) this.block();
    this.tap = !this.blocked && this.contacts.size === 1 ? contact : undefined;
    this.coast = undefined;
    this.resetPair(contact.time);
  }

  move(contact: Contact): TouchDelta | null {
    if (!this.contacts.has(contact.id)) return null;
    this.contacts.set(contact.id, { x: contact.x, y: contact.y });
    if (this.tap && !isTap(this.tap, contact)) this.tap = undefined;
    const previous = this.samples.at(-1);
    if (!previous) return null;

    const { x, y, dist } = this.pairMetrics();
    if (x === previous.x && y === previous.y && dist === previous.dist) return null;
    if (!this.pinching && this.baseDist >= MIN_PINCH_DISTANCE && Math.abs(dist - this.baseDist) >= PINCH_SLOP) {
      this.pinching = true;
      this.pinchDist = this.baseDist;
    }
    let scale = 1;
    if (this.pinching && this.pinchDist >= MIN_PINCH_DISTANCE && dist >= MIN_PINCH_DISTANCE) {
      scale = dist / this.pinchDist;
      this.pinchDist = dist;
    }
    this.samples.push({ x, y, dist, time: contact.time });
    while (this.samples.length > 2 && this.samples[1].time < contact.time - VELOCITY_WINDOW) {
      this.samples.shift();
    }
    return { prevX: previous.x, prevY: previous.y, x, y, scale };
  }

  finish(contact: Contact, cancelled: boolean) {
    if (!this.contacts.delete(contact.id)) return;
    const tap = !cancelled && this.tap?.id === contact.id && isTap(this.tap, contact);
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (last && first) {
      const duration = Math.max(16, Math.min(VELOCITY_WINDOW, contact.time - first.time));
      const panDist = Math.hypot(first.x - last.x, first.y - last.y);
      const pinchDist = Math.abs(last.dist - first.dist);
      if (pinchDist <= panDist * 0.6) {
        this.coast = {
          vx: clampSpeed((first.x - last.x) / duration),
          vy: clampSpeed((first.y - last.y) / duration),
          movedAt: last.time,
        };
      } else {
        this.coast = undefined;
      }
    }
    this.tap = undefined;
    if (cancelled) this.block();
    let vx = 0;
    let vy = 0;
    if (!this.contacts.size) {
      if (this.coast && contact.time - this.coast.movedAt < VELOCITY_WINDOW) {
        vx = this.coast.vx;
        vy = this.coast.vy;
      }
      this.coast = undefined;
      this.blocked = false;
    }
    this.resetPair(contact.time);
    return { tap, vx, vy };
  }
}
