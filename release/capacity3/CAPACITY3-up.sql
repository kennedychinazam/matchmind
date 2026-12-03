-- Applied to production 2026-11-21 18:26 UTC. Edition bound 1500 -> 3000 cards, 2 MiB -> 4 MiB,
-- after added competitions pushed the window to 1701 cards. Down: swap the numbers back.
begin;
grant mm_display_materializer to current_user with set true, inherit true;
alter table mm_fixture_delivery.editions drop constraint editions_expected_cards_check, add constraint editions_expected_cards_check check(expected_cards between 0 and 3000);
alter table mm_fixture_delivery.editions drop constraint editions_expected_predictions_check, add constraint editions_expected_predictions_check check(expected_predictions between 0 and 3000);
-- Edit the installed functions without replacing unrelated release changes.
do $capacity$
declare
  target regprocedure;
  definition text;
  edit record;
begin
  for target in select unnest(array[
    'mm_fixture_delivery.payload_valid(jsonb)'::regprocedure,
    'mm_fixture_delivery.materialize()'::regprocedure
  ]) loop
    definition := pg_get_functiondef(target);
    for edit in select * from (values
      ('mm_fixture_delivery.payload_valid(jsonb)'::regprocedure,
       '"updated_at","provider","prediction"],"nullable":false},"max":1500}',
       '"updated_at","provider","prediction"],"nullable":false},"max":3000}'),
      ('mm_fixture_delivery.payload_valid(jsonb)'::regprocedure,
       'octet_length(v::text)>2097152','octet_length(v::text)>4194304'),
      ('mm_fixture_delivery.materialize()'::regprocedure,
       'if nc>1500 then','if nc>3000 then'),
      ('mm_fixture_delivery.materialize()'::regprocedure,
       'the 1500-card bound','the 3000-card bound'),
      ('mm_fixture_delivery.materialize()'::regprocedure,
       'if nb>2097152 then','if nb>4194304 then'),
      ('mm_fixture_delivery.materialize()'::regprocedure,
       'the 2 MiB bound','the 4 MiB bound')
    ) as edits(fn,old_text,new_text) where fn=target loop
      if cardinality(string_to_array(definition,edit.old_text)) <> 2 then
        raise exception 'Unexpected capacity definition for % at %',target,edit.old_text;
      end if;
      definition := replace(definition,edit.old_text,edit.new_text);
    end loop;
    execute definition;
  end loop;
end
$capacity$;
revoke mm_display_materializer from current_user;
commit;
