import { classifyMatchPause } from "./match-pause.mjs";

// bomb.countdown and phase_countdowns can both become the kit timer while
// defusing. Preserve the planted deadline independently across those packets.
export class BombClock {
  constructor(duration = 40) {
    this.duration = duration;
    this.reset();
  }
  reset() {
    this.key = "";
    this.endsAt = 0;
    this.total = this.duration;
    this.pausedRemaining = null;
  }
  apply(frame) {
    const key = `${frame.map}:${frame.round}`;
    const inactive = ["waiting", "warmup", "freezetime", "gameover"].includes(
      frame.phase,
    );
    if (key !== this.key || inactive) {
      this.reset();
      this.key = key;
    }
    const stamp = Number.isFinite(frame.clockAt) ? frame.clockAt : Date.now();
    const paused = classifyMatchPause(frame.phase).active;
    const bomb = frame.bomb;
    if (!bomb) {
      // A short missing bomb component must not make a paused deadline run.
      if (paused && this.endsAt) {
        this.pausedRemaining ??= Math.max(0, this.endsAt - stamp);
        this.endsAt = stamp + this.pausedRemaining;
      } else if (!paused && this.pausedRemaining !== null) {
        this.endsAt = stamp + this.pausedRemaining;
        this.pausedRemaining = null;
      }
      return frame;
    }
    const state = bomb.state;
    if (
      inactive ||
      frame.roundState === "over" ||
      !["planted", "defusing"].includes(state)
    ) {
      this.endsAt = 0;
      this.total = this.duration;
      this.pausedRemaining = null;
    } else if (paused) {
      if (Number.isFinite(bomb.explosionEndsAt) && bomb.explosionEndsAt > 0) {
        // Enriched server frames already carry the frozen remaining interval.
        // Applying the same frame again must not add the pause a second time.
        this.pausedRemaining = Math.max(0, bomb.explosionEndsAt - stamp);
        this.total = bomb.explosionDuration || this.total;
      } else if (state === "planted" && bomb.countdown > 0) {
        this.pausedRemaining = bomb.countdown * 1000;
        this.total = Math.max(this.total, bomb.countdown);
      } else if (this.pausedRemaining === null && this.endsAt) {
        // While defusing, countdown describes the kit, never the C4 fuse.
        this.pausedRemaining = Math.max(0, this.endsAt - stamp);
      }
      this.endsAt =
        this.pausedRemaining === null ? 0 : stamp + this.pausedRemaining;
    } else if (this.pausedRemaining !== null) {
      this.endsAt =
        Number.isFinite(bomb.explosionEndsAt) && bomb.explosionEndsAt > 0
          ? bomb.explosionEndsAt
          : stamp + this.pausedRemaining;
      this.total = bomb.explosionDuration || this.total;
      this.pausedRemaining = null;
    } else if (
      Number.isFinite(bomb.explosionEndsAt) &&
      bomb.explosionEndsAt > 0
    ) {
      this.endsAt = bomb.explosionEndsAt;
      this.total = bomb.explosionDuration || this.duration;
    } else if (state === "planted" && Number.isFinite(bomb.countdown)) {
      const candidate = stamp + Math.max(0, bomb.countdown) * 1000;
      // A resumed planted packet can briefly retain the old kit countdown.
      // Do not let that discontinuity replace an already established deadline.
      if (!this.endsAt || Math.abs(candidate - this.endsAt) <= 1500) {
        this.endsAt = this.endsAt
          ? Math.min(this.endsAt, candidate)
          : candidate;
        this.total = Math.max(this.total, bomb.countdown);
      }
    } else if (
      !this.endsAt &&
      state === "defusing" &&
      frame.phase === "bomb" &&
      Number.isFinite(frame.countdown) &&
      frame.countdown > 0
    ) {
      // A phase explicitly marked bomb is an independent explosion clock.
      this.endsAt = stamp + frame.countdown * 1000;
      this.total = Math.max(this.total, frame.countdown);
    }
    return {
      ...frame,
      bomb: {
        ...bomb,
        explosionEndsAt: this.endsAt,
        explosionDuration: this.total,
        explosionEstimated: !this.endsAt,
      },
    };
  }
}
