import cron from 'node-cron';
import { Op, type Transaction } from 'sequelize';
import { Company } from '../models/Company.js';
import { RemoteWorkSession } from '../models/RemoteWork.js';
import { runWithTenant, runWithoutTenant } from '../tenancy/tenantContext.js';

// Cascading FKs remove the check-ins and journal, leaving time records intact.
export const purgeExpiredRemoteWorkSessions = (now = new Date(), transaction?: Transaction) => RemoteWorkSession.destroy({ where: { retention_until: { [Op.lte]: now } }, transaction });
export const cleanExpiredRemoteWork = async () => runWithoutTenant(async () => {
  const companies = await Company.findAll({ attributes: ['id'] });
  let removed = 0;
  for (const company of companies) removed += await runWithTenant(company.id, () => purgeExpiredRemoteWorkSessions());
  return removed;
});
export const startRemoteWorkRetentionJob = () => {
  void cleanExpiredRemoteWork().catch(error => console.error('Remote work retention deferred:', (error as Error).message));
  return cron.schedule('35 4 * * *', () => { void cleanExpiredRemoteWork().catch(error => console.error('Remote work retention failed:', (error as Error).message)); }, { timezone: 'America/Sao_Paulo' });
};
