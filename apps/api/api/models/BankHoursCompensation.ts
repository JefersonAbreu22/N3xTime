import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database.js';

export class BankHoursCompensation extends Model {
  declare id: number;
  declare user_id: number;
  declare leave_date: string;
  declare mode: 'full_day' | 'half_day' | 'hours';
  declare minutes: number;
  declare start_time: string | null;
  declare end_time: string | null;
  declare reason: string;
  declare available_before: number;
  declare available_after: number;
  declare request_key: string;
  declare created_by: number;
  declare created_at: Date;
  declare reversed_by: number | null;
  declare reversed_at: Date | null;
  declare reversal_reason: string | null;
}

BankHoursCompensation.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  leave_date: { type: DataTypes.DATEONLY, allowNull: false },
  mode: { type: DataTypes.ENUM('full_day', 'half_day', 'hours'), allowNull: false },
  minutes: { type: DataTypes.INTEGER, allowNull: false },
  start_time: { type: DataTypes.STRING(5), allowNull: true },
  end_time: { type: DataTypes.STRING(5), allowNull: true },
  reason: { type: DataTypes.STRING(1000), allowNull: false },
  available_before: { type: DataTypes.INTEGER, allowNull: false },
  available_after: { type: DataTypes.INTEGER, allowNull: false },
  request_key: { type: DataTypes.STRING(36), allowNull: false },
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  reversed_by: { type: DataTypes.INTEGER, allowNull: true },
  reversed_at: { type: DataTypes.DATE, allowNull: true },
  reversal_reason: { type: DataTypes.STRING(1000), allowNull: true },
}, {
  sequelize, tableName: 'bank_hours_compensations', timestamps: true, createdAt: 'created_at', updatedAt: false,
  indexes: [{ fields: ['company_id', 'request_key'], unique: true }, { fields: ['user_id', 'leave_date'] }],
});
