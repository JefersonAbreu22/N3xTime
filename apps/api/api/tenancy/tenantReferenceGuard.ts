import { Model, ModelStatic, type Transaction } from 'sequelize';

export class TenantReferenceError extends Error {
  readonly statusCode = 400;

  constructor(field: string) {
    super(`A referência ${field} não pertence à empresa autenticada.`);
    this.name = 'TenantReferenceError';
  }
}

export const guardTenantReference = (
  source: ModelStatic<Model>,
  field: string,
  target: ModelStatic<Model>
) => {
  source.addHook('beforeValidate', async (instance: Model, options) => {
    const referenceId = instance.getDataValue(field);
    if (referenceId === null || referenceId === undefined) return;

    const transaction = (options as { transaction?: Transaction }).transaction;
    const existsInTenant = await target.count({ where: { id: referenceId }, transaction });
    if (!existsInTenant) {
      throw new TenantReferenceError(field);
    }
  });
};
