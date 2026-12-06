-- Scale indexes for 1,500+ concurrent users across web queries and worker ticks.
create index if not exists session_user on session(userId);
create index if not exists account_user on account(userId);
create index if not exists user_strategies_user_position on user_strategies(user_id, position);
create index if not exists idx_trades_user_status_ts on trades(user_id, status, ts desc);
create index if not exists idx_trades_user_tax on trades(user_id, dry_run, status, side, ts);
create index if not exists idx_positions_user_qty on positions(user_id, qty);
create index if not exists idx_bot_state_active_user on bot_state(active, user_id);
create index if not exists idx_equity_ts on equity_snapshots(ts);
create index if not exists idx_subscription_checkouts_user_status on subscription_checkouts(user_id, status);
create index if not exists idx_user_email_lower on user(lower(email));
