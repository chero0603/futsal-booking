// D1 の読み書きをまとめて渡す（リクエストごとに作る）。SQL はこの下の db/ にだけ書く
import { adminStore } from "./db/admins.ts";
import { auditLogStore } from "./db/audit-log.ts";
import { bookingStore } from "./db/bookings.ts";
import { checkinStore } from "./db/checkins.ts";
import { codeCheckStore } from "./db/code-checks.ts";
import { codeStore } from "./db/codes.ts";
import { courtStore } from "./db/courts.ts";
import { courtUseStore } from "./db/court-uses.ts";
import { customerStore } from "./db/customers.ts";
import { deviceStore } from "./db/devices.ts";
import { entryStore } from "./db/entries.ts";
import { eventMessageStore } from "./db/event-messages.ts";
import { eventSeriesStore } from "./db/event-series.ts";
import { eventStore } from "./db/events.ts";
import { facilityStore } from "./db/facilities.ts";
import { firstPhoneStore } from "./db/first-phones.ts";
import { importStore } from "./db/imports.ts";
import { importEventStore } from "./db/import-events.ts";
import { importUseStore } from "./db/import-uses.ts";
import { rateStore } from "./db/rates.ts";
import { memberStore } from "./db/members.ts";
import { shareStore } from "./db/shares.ts";
import { accountStore, lineStore, passkeyStore, sessionStore } from "./db/credentials.ts";
import { setupStore } from "./db/setup.ts";
import { signUpStore } from "./db/signups.ts";
import { statsStore } from "./db/stats.ts";
import { statsDetailStore } from "./db/stats-details.ts";
import { openedTurnStore } from "./db/opened-turns.ts";
import { ownBookingStore } from "./db/own-bookings.ts";
import { pushDeviceStore } from "./db/push-devices.ts";
import { membershipStore, tenantStore } from "./db/tenants.ts";
import { throttleStore } from "./db/throttle.ts";
import { userStore } from "./db/users.ts";
import { visitStore } from "./db/visits.ts";
import { waitStore } from "./db/waits.ts";
import { weekCopyStore } from "./db/week-copies.ts";
import { weeklyMailStore } from "./db/weekly-mails.ts";

export const createStore = (db: D1Database) => ({
  users: userStore(db),
  devices: deviceStore(db),
  passkeys: passkeyStore(db),
  accounts: accountStore(db),
  lines: lineStore(db),
  sessions: sessionStore(db),
  pushDevices: pushDeviceStore(db),
  throttle: throttleStore(db),
  codes: codeStore(db),
  codeChecks: codeCheckStore(db),
  signUps: signUpStore(db),
  admins: adminStore(db),
  auditLog: auditLogStore(db),
  tenants: tenantStore(db),
  memberships: membershipStore(db),
  members: memberStore(db),
  facilities: facilityStore(db),
  setup: setupStore(db),
  courts: courtStore(db),
  rates: rateStore(db),
  courtUses: courtUseStore(db),
  bookings: bookingStore(db),
  events: eventStore(db),
  eventSeries: eventSeriesStore(db),
  eventMessages: eventMessageStore(db),
  entries: entryStore(db),
  waits: waitStore(db),
  visits: visitStore(db),
  openedTurns: openedTurnStore(db),
  ownBookings: ownBookingStore(db),
  shares: shareStore(db),
  stats: statsStore(db),
  statsDetails: statsDetailStore(db),
  weeklyMails: weeklyMailStore(db),
  customers: customerStore(db),
  firstPhones: firstPhoneStore(db),
  imports: importStore(db),
  importEvents: importEventStore(db),
  importUses: importUseStore(db),
  weekCopies: weekCopyStore(db),
  checkins: checkinStore(db),
});

export type Store = ReturnType<typeof createStore>;
