-- The agreed plans: Starter, Desk and Network. Business becomes Desk, and
-- Professional and Enterprise become Network, the plan with no limits.
ALTER TYPE "SubscriptionPlan" RENAME TO "SubscriptionPlan_old";
CREATE TYPE "SubscriptionPlan" AS ENUM ('STARTER', 'DESK', 'NETWORK');
ALTER TABLE "Subscription" ALTER COLUMN "plan" DROP DEFAULT;
ALTER TABLE "Subscription"
  ALTER COLUMN "plan" TYPE "SubscriptionPlan"
  USING (CASE "plan"::text
    WHEN 'STARTER' THEN 'STARTER'
    WHEN 'BUSINESS' THEN 'DESK'
    ELSE 'NETWORK'
  END)::"SubscriptionPlan";
ALTER TABLE "Subscription" ALTER COLUMN "plan" SET DEFAULT 'STARTER';
DROP TYPE "SubscriptionPlan_old";
