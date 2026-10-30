import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database.js';

export class RemoteWorkPolicy extends Model {
  declare id: number;
  declare enabled: boolean;
  declare enabled_since: Date | null;
  declare default_details_required: boolean;
  declare desktop_notifications_enabled: boolean;
  declare reminder_minutes: number;
  declare requirements_changed_at: Date | null;
  declare interval_minutes: number;
  declare response_minutes: number;
  declare max_check_ins: number; // Legacy policy column; new policies always save zero.
  declare retention_days: number;
}
RemoteWorkPolicy.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  enabled_since: { type: DataTypes.DATE, allowNull: true },
  default_details_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  desktop_notifications_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  reminder_minutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 10 },
  requirements_changed_at: { type: DataTypes.DATE, allowNull: true },
  interval_minutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 120 },
  response_minutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 20 },
  max_check_ins: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
  retention_days: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 180 },
}, { sequelize, tableName: 'remote_work_policies', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

export class RemoteWorkSession extends Model {
  declare id: number;
  declare user_id: number;
  declare work_date: string;
  declare entry_record_id: number | null;
  declare started_at: Date;
  declare ended_at: Date | null;
  declare clock_state: 'working' | 'paused' | 'ended' | 'unavailable';
  declare interval_minutes: number;
  declare response_minutes: number;
  declare max_check_ins: number; // Zero means continuous; positive values preserve legacy session rules.
  declare plan: string | null;
  declare planned_at: Date | null;
  declare deliveries: string | null;
  declare blockers: string | null;
  declare links: string[] | null;
  declare submitted_at: Date | null;
  declare review_state: 'pending' | 'clarification_requested' | 'replied' | 'reviewed';
  declare retention_until: Date;
}
RemoteWorkSession.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  work_date: { type: DataTypes.DATEONLY, allowNull: false },
  entry_record_id: { type: DataTypes.INTEGER, allowNull: true },
  started_at: { type: DataTypes.DATE, allowNull: false },
  ended_at: { type: DataTypes.DATE, allowNull: true },
  clock_state: { type: DataTypes.ENUM('working', 'paused', 'ended', 'unavailable'), allowNull: false, defaultValue: 'working' },
  interval_minutes: { type: DataTypes.INTEGER, allowNull: false },
  response_minutes: { type: DataTypes.INTEGER, allowNull: false },
  max_check_ins: { type: DataTypes.INTEGER, allowNull: false },
  plan: { type: DataTypes.TEXT, allowNull: true },
  planned_at: { type: DataTypes.DATE, allowNull: true },
  deliveries: { type: DataTypes.TEXT, allowNull: true },
  blockers: { type: DataTypes.TEXT, allowNull: true },
  links: { type: DataTypes.JSON, allowNull: true },
  submitted_at: { type: DataTypes.DATE, allowNull: true },
  review_state: { type: DataTypes.ENUM('pending', 'clarification_requested', 'replied', 'reviewed'), allowNull: false, defaultValue: 'pending' },
  retention_until: { type: DataTypes.DATE, allowNull: false },
}, { sequelize, tableName: 'remote_work_sessions', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

export class RemoteWorkCheckIn extends Model {
  declare id: number;
  declare session_id: number;
  declare ordinal: number;
  declare due_at: Date | null;
  declare expires_at: Date | null;
  declare cancelled: boolean;
  declare responded_at: Date | null;
  declare activity: string | null;
  declare explanation: string | null;
  declare on_time: boolean | null;
}
RemoteWorkCheckIn.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  session_id: { type: DataTypes.INTEGER, allowNull: false },
  ordinal: { type: DataTypes.INTEGER, allowNull: false },
  due_at: { type: DataTypes.DATE, allowNull: true },
  expires_at: { type: DataTypes.DATE, allowNull: true },
  cancelled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  responded_at: { type: DataTypes.DATE, allowNull: true },
  activity: { type: DataTypes.TEXT, allowNull: true },
  explanation: { type: DataTypes.TEXT, allowNull: true },
  on_time: { type: DataTypes.BOOLEAN, allowNull: true },
}, { sequelize, tableName: 'remote_work_check_ins', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

export class RemoteWorkEvent extends Model {
  declare id: number;
  declare session_id: number;
  declare actor_id: number | null;
  declare kind: 'plan' | 'delivery' | 'clarification_request' | 'clarification_reply' | 'review';
  declare body: string;
  declare readonly created_at: Date;
}
RemoteWorkEvent.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  session_id: { type: DataTypes.INTEGER, allowNull: false },
  actor_id: { type: DataTypes.INTEGER, allowNull: true },
  kind: { type: DataTypes.ENUM('plan', 'delivery', 'clarification_request', 'clarification_reply', 'review'), allowNull: false },
  body: { type: DataTypes.TEXT, allowNull: false },
}, { sequelize, tableName: 'remote_work_events', timestamps: true, createdAt: 'created_at', updatedAt: false });

export class RemoteWorkAttachment extends Model {
  declare id: number;
  declare session_id: number;
  declare event_id: number | null;
  declare check_in_id: number | null;
  declare context_key: string;
  declare stage: 'plan' | 'check_in' | 'delivery' | 'reply';
  declare filename: string;
  declare mime_type: string;
  declare byte_size: number;
  declare sha256: string;
  declare file_data: Buffer;
}
RemoteWorkAttachment.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  session_id: { type: DataTypes.INTEGER, allowNull: false },
  event_id: { type: DataTypes.INTEGER, allowNull: true },
  check_in_id: { type: DataTypes.INTEGER, allowNull: true },
  context_key: { type: DataTypes.STRING(40), allowNull: false },
  stage: { type: DataTypes.ENUM('plan', 'check_in', 'delivery', 'reply'), allowNull: false },
  filename: { type: DataTypes.STRING(220), allowNull: false },
  mime_type: { type: DataTypes.STRING(40), allowNull: false },
  byte_size: { type: DataTypes.INTEGER, allowNull: false },
  sha256: { type: DataTypes.STRING(64), allowNull: false },
  file_data: { type: DataTypes.BLOB('medium'), allowNull: false },
}, { sequelize, tableName: 'remote_work_attachments', timestamps: true, createdAt: 'created_at', updatedAt: false,
  defaultScope: { attributes: { exclude: ['file_data', 'sha256'] } },
  scopes: { withFileData: { attributes: { include: ['file_data', 'sha256'] } } },
});
