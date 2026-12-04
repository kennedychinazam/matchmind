-- Local synthetic integration: run after the accepted versioned-delivery migration.
BEGIN;
INSERT INTO mm_fixture_delivery.principals VALUES
 ('33333333-3333-4333-8333-333333333333','publisher',true,now()+interval '1 hour','synthetic-only');
UPDATE public.shared_records SET payload=jsonb_set(payload,'{rows,0,info}','{"o25":0.702,"bts":0.7}'::jsonb)
 WHERE key='board';
UPDATE public.odds_snapshots SET mins_to_kick=30,h=1.75,o25=1.9 WHERE fxid=910999;
INSERT INTO public.lean_picks (fxid,lid,code,market,prob,kickoff,ktime,build)
 SELECT fxid,lid,'BTS','BTTS Yes',0.70,date::date,time,368 FROM public.fixtures WHERE fxid=910999;
SET LOCAL request.jwt.claims='{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
SET LOCAL ROLE authenticated;
SELECT public.matchmind_publish_display_v1();
COMMIT;
