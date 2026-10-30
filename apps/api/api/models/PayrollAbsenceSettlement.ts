import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database.js';

export class PayrollAbsenceSettlement extends Model {
  declare id: number;
  declare user_id: number;
  declare absence_date: string;
  declare minutes: number;
  declare payroll_month: string;
  declare reason: string;
  declare request_key: string;
  declare created_by: number;
  declare created_at: Date;
  declare reversed_by: number | null;
  declare reversed_at: Date | null;
  declare reversal_reason: string | null;
}

PayrollAbsenceSettlement.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  absence_date: { type: DataTypes.DATEONLY, allowNull: false },
  minutes: { type: DataTypes.INTEGER, allowNull: false },
  payroll_month: { type: DataTypes.STRING(7), allowNull: false },
  reason: { type: DataTypes.STRING(1000), allowNull: false },
  request_key: { type: DataTypes.STRING(36), allowNull: false },
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  reversed_by: { type: DataTypes.INTEGER, allowNull: true },
  reversed_at: { type: DataTypes.DATE, allowNull: true },
  reversal_reason: { type: DataTypes.STRING(1000), allowNull: true },
}, {
  sequelize, tableName: 'payroll_absence_settlements', timestamps: true, createdAt: 'created_at', updatedAt: false,
  indexes: [{ fields: ['company_id', 'request_key'], unique: true }],
});
