import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database.js';
import { User } from './User.js';
import type { DailyAttendanceReport } from '../services/DailyAttendanceReportService.js';

export type DailyAttendanceEmailStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'skipped';

export class DailyAttendanceEmail extends Model {
  declare id: number;
  declare company_id: number;
  declare leader_id: number;
  declare report_date: string;
  declare recipient: string | null;
  declare status: DailyAttendanceEmailStatus;
  declare payload: DailyAttendanceReport | null;
  declare attempt_count: number;
  declare employee_count: number;
  declare no_marks_count: number;
  declare attempted_at: Date | null;
  declare next_attempt_at: Date | null;
  declare sent_at: Date | null;
  declare message_id: string | null;
  declare smtp_response: string | null;
  declare smtp_code: string | null;
  declare error_message: string | null;
  declare readonly created_at: Date;
  declare readonly updated_at: Date;
}

DailyAttendanceEmail.init({
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  leader_id: { type: DataTypes.INTEGER, allowNull: false },
  report_date: { type: DataTypes.DATEONLY, allowNull: false },
  recipient: { type: DataTypes.STRING(255), allowNull: true },
  status: { type: DataTypes.ENUM('pending', 'sending', 'sent', 'failed', 'uncertain', 'skipped'), allowNull: false, defaultValue: 'pending' },
  payload: { type: DataTypes.JSON, allowNull: true, get() {
    const value = this.getDataValue('payload');
    return typeof value === 'string' ? JSON.parse(value) : value;
  } },
  attempt_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  employee_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  no_marks_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  attempted_at: { type: DataTypes.DATE, allowNull: true },
  next_attempt_at: { type: DataTypes.DATE, allowNull: true },
  sent_at: { type: DataTypes.DATE, allowNull: true },
  message_id: { type: DataTypes.STRING(255), allowNull: true },
  smtp_response: { type: DataTypes.TEXT, allowNull: true },
  smtp_code: { type: DataTypes.STRING(80), allowNull: true },
  error_message: { type: DataTypes.TEXT, allowNull: true },
}, {
  sequelize, tableName: 'daily_attendance_emails', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [
    { name: 'daily_attendance_emails_leader_date', unique: true, fields: ['company_id', 'leader_id', 'report_date'] },
    { name: 'daily_attendance_emails_queue', fields: ['company_id', 'status', 'next_attempt_at'] },
  ],
});

DailyAttendanceEmail.belongsTo(User, { foreignKey: 'leader_id', as: 'leader' });
