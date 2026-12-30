import type { HudAlert, WalkthroughMilestone } from '../types/roadmap.ts';

export interface MiniHudView {
  warning: { title: string; message: string } | null;
  nextObjectives: WalkthroughMilestone[];
  completed: number;
  total: number;
  pct: number;
}

/** Picks the little that fits in the pop-out: one missable warning and the next two objectives. */
export function selectMiniHud(
  milestones: WalkthroughMilestone[],
  alerts: HudAlert[],
): MiniHudView {
  const open = milestones.filter((m) => m.status !== 'completed' && m.status !== 'missed');
  const openIds = new Set(open.map((m) => m.id));

  // Alerts arrive newest first. One tied to an objective that is already done is no longer active.
  const alert = alerts.find(
    (a) => a.urgency === 'critical_missable' && (!a.milestoneId || openIds.has(a.milestoneId)),
  );
  const missable = open.find((m) => m.is_missable);
  const warning = alert
    ? { title: alert.title, message: alert.message }
    : missable
      ? {
          title: missable.title,
          message: missable.point_of_no_return_warning || missable.action_steps,
        }
      : null;
  const warnedId = alert ? alert.milestoneId : missable?.id;

  const queue = open.filter((m) => m.id !== warnedId);
  const nextObjectives = [
    ...queue.filter((m) => m.status === 'in_progress'),
    ...queue.filter((m) => m.status === 'pending'),
  ].slice(0, 2);

  const total = milestones.length;
  const completed = milestones.filter((m) => m.status === 'completed').length;
  return {
    warning,
    nextObjectives,
    completed,
    total,
    pct: total > 0 ? Math.round((completed / total) * 100) : 0,
  };
}
