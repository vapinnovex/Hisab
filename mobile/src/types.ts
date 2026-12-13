import type { NavigatorScreenParams } from '@react-navigation/native';
export type Role = 'OWNER' | 'MANAGER' | 'WORKER';
export type Language = 'en' | 'hi' | 'mr';
export type ShopSettings = {
  manager_can_manage_staff_payments: boolean;
  hishob_mode: 'ENTRIES' | 'COUNTED' | 'BILLING';
  attendance_enabled: boolean;
  attendance_mode: 'CHECK_IN_ONLY' | 'CHECK_IN_OUT';
  manager_can_manage_attendance: boolean;
  manager_can_correct_face_attendance: boolean;
  manager_can_mark_own_attendance: boolean;
  manager_can_reset_worker_passwords: boolean;
  manager_can_add_workers: boolean;
  manager_can_edit_workers: boolean;
  workers_can_view_attendance: boolean;
  manager_can_access_hishob: boolean;
  manager_can_close_hishob: boolean;
  goods_received_enabled: boolean;
  manager_can_record_goods: boolean;
};
export type Permissions = {
  manage_staff_payments: boolean;
  view_hishob: boolean;
  add_hishob_transactions: boolean;
  edit_hishob_transactions: boolean;
  close_hishob: boolean;
  reopen_hishob: boolean;
  manage_attendance: boolean;
  mark_own_attendance: boolean;
  reset_worker_passwords: boolean;
  add_workers: boolean;
  edit_workers: boolean;
  manage_managers: boolean;
  manage_settings: boolean;
  view_own_attendance: boolean;
  record_goods?: boolean;
  delete_goods?: boolean;
};

export type Status = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE' | 'NOT_MARKED';
export type Shop = {
  face_attendance_enabled?: boolean;
  id: string;
  name: string;
  timezone: string;
  language: Language;
  settings: ShopSettings;
  created_at?: string;
};
export type Membership = {
  id: string;
  shop_id: string;
  role: Role;
  permissions: Permissions;
  shop: Shop;
  worker_name: string | null;
};
export type Session = {
  user: {
    id: string;
    mobile: string;
    name?: string;
    email?: string;
    password_ready: boolean;
    email_verified: boolean;
    language?: Language | null;
  };
  role: Role;
  memberships: Membership[];
};
export type Worker = {
  login_enabled: boolean;
  revision: number;
  id: string;
  role: 'MANAGER' | 'WORKER';
  password_ready: boolean;
  password_reset_requested: boolean;
  password_reset_required: boolean;
  name: string;
  mobile: string;
  active: boolean;
  created_at: string;
};
export type Attendance = {
  id: string | null;
  worker_id: string;
  date: string;
  status: Status;
  check_in: string | null;
  check_out: string | null;
  source: Role | 'SELF' | 'FACE' | null;
  attendance_mode?: 'CHECK_IN_ONLY' | 'CHECK_IN_OUT';
  note: string;
  is_open: boolean;
};
export type Today = {
  face_attendance_enabled?: boolean;
  permissions?: Permissions;
  date: string;
  timezone: string;
  attendance: Attendance;
  active_shift: Attendance | null;
  settings: ShopSettings;
};
export type OwnerToday = {
  face_attendance_enabled?: boolean;
  date: string;
  timezone: string;
  rows: {
    worker: Worker;
    attendance: Attendance;
    active_shift: Attendance | null;
    can_mark: boolean;
    can_edit: boolean;
  }[];
  settings: ShopSettings;
  permissions: Permissions;
};
export type History = {
  can_edit?: boolean;
  can_mark?: boolean;
  month: string;
  timezone: string;
  days: Attendance[];
  today: string;
  joined_on: string;
  summary: Record<Status, number>;
};
export type Challenge = {
  challenge_id: string;
  expires_in: number;
  resend_after: number;
  dev_otp?: string;
};
export type HishobRoutes = {
  CustomerDues: undefined;
  HishobToday: undefined;
  HishobHistory: undefined;
  HishobDetails: { dayId: string };
  HishobTransaction: { dayId: string; entryId?: string; initialType?: 'CREDIT_SALE' };
  HishobTransactions: { dayId: string };
  HishobClose: { dayId: string };
  HishobSearch: undefined;
};
export type AttendanceEntry = {
  status?: 'ALL' | Status;
  openCalendar?: boolean;
  requestId?: string;
};
export type AttendanceTab =
  NavigatorScreenParams<{ TodayAttendanceRoot: AttendanceEntry | undefined }> | undefined;
export type TabRoutes = {
  Hishob: NavigatorScreenParams<HishobRoutes> | undefined;
  Dashboard: undefined;
  TodayAttendance: AttendanceTab;
  Workers: undefined;
  MyAttendance: undefined;
  Profile: undefined;
};
export type Routes = HishobRoutes & {
  RadioSoftReal: undefined;
  GoodsReceived: undefined;
  GoodsEntry: { id?: string } | undefined;
  GoodsDetail: { id: string };
  RadioSoftSetup: undefined;
  RadioSoftBills: undefined;
  StaffDetails: { staffId: string } | undefined;
  StaffReference: { staffId: string };
  StaffNote: { staffId: string; name: string };
  StaffPayment: {
    staffId: string;
    name: string;
    purchase?: { sourceDayId: string; entryId: string; remaining: string };
  };
  Hishob: NavigatorScreenParams<HishobRoutes> | undefined;
  DashboardRoot: undefined;
  TodayAttendanceRoot: AttendanceEntry | undefined;
  WorkersRoot: undefined;
  MyAttendanceRoot: undefined;
  ProfileRoot: undefined;
  MainTabs: undefined;
  OwnerProfile: undefined;
  ChangeMobile: undefined;
  ChangeEmail: undefined;
  Support: undefined;
  LanguageSettings: undefined;
  PasswordSecurity: undefined;
  StaffPasswordAccess: { worker: Worker };
  RoleSelection: undefined;
  MobileLogin: { role: Role };
  ShopSetup: undefined;
  Dashboard: undefined;
  Workers: undefined;
  Managers: undefined;
  ShopSettings: undefined;
  FaceAttendance: undefined;
  AttendanceActivity: undefined;
  WorkerForm: { worker?: Worker; kind?: 'WORKER' | 'MANAGER' } | undefined;
  TodayAttendance: AttendanceTab;
  WorkerHistory: { worker: Worker; date?: string };
  MyAttendance: undefined;
  Profile: undefined;
};
