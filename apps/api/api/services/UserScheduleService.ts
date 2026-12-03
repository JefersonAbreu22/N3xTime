import { Op, type Transaction } from 'sequelize';
import { User } from '../models/User.js';
import { WorkSchedule } from '../models/WorkSchedule.js';
import { UserScheduleVersion } from '../models/UserScheduleVersion.js';
import { bankHoursToday } from './BankHoursCompensation.js';

export const resolveScheduleForDate = (
  fallback: WorkSchedule | null | undefined,
  versions: readonly UserScheduleVersion[] | undefined,
  date: string
): WorkSchedule | null => {
  if (!versions?.length) return fallback ?? null;
  for (let index = versions.length - 1; index >= 0; index--) {
    if (versions[index].effective_from <= date) return versions[index].schedule ?? null;
  }
  return null;
};

export const loadScheduleVersions = async (users: User[], transaction?: Transaction) => {
  if (!users.length) return;
  const versions = await UserScheduleVersion.findAll({
    where: { user_id: { [Op.in]: users.map(user => user.id) } },
    include: [{ model: WorkSchedule, as: 'schedule', required: false }],
    order: [['effective_from', 'ASC'], ['id', 'ASC']], transaction,
  });
  const byUser = new Map<number, UserScheduleVersion[]>();
  for (const version of versions) {
    const bucket = byUser.get(version.user_id) ?? [];
    bucket.push(version);
    byUser.set(version.user_id, bucket);
  }
  for (const user of users) {
    user.schedule_versions = byUser.get(user.id) ?? [];
    user.schedule = resolveScheduleForDate(user.schedule, user.schedule_versions, bankHoursToday());
    user.setDataValue('schedule', user.schedule);
  }
};

export const scheduleForDate = (user: User, date: string) =>
  resolveScheduleForDate(user.schedule, user.schedule_versions, date);
