import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database.js';
import { User } from './User.js';
import { WorkSchedule } from './WorkSchedule.js';

export class UserScheduleVersion extends Model {
  declare id: number;
  declare company_id: number;
  declare user_id: number;
  declare schedule_id: number | null;
  declare effective_from: string;
  declare created_by: number | null;
  declare readonly created_at: Date;
  declare schedule?: WorkSchedule | null;
}

UserScheduleVersion.init({
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  schedule_id: { type: DataTypes.INTEGER, allowNull: true },
  effective_from: { type: DataTypes.DATEONLY, allowNull: false },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
  sequelize,
  tableName: 'user_schedule_versions',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
  indexes: [{ unique: true, fields: ['company_id', 'user_id', 'effective_from'], name: 'user_schedule_versions_user_date' }],
});

UserScheduleVersion.belongsTo(WorkSchedule, { foreignKey: 'schedule_id', as: 'schedule' });
UserScheduleVersion.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
