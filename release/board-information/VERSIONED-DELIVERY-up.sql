-- Isolated migration proposal. Transaction 1 can ship before transaction 2.
BEGIN;
CREATE OR REPLACE FUNCTION public.matchmind_display_v1(screen text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH served AS MATERIALIZED (SELECT mm_fixture_delivery.display(screen) AS doc)
 SELECT CASE WHEN jsonb_typeof(doc#>'{board,rows}')='array' THEN
   jsonb_set(doc,'{board,rows}', COALESCE((
     SELECT jsonb_agg(r - 'info' ORDER BY pos)
     FROM jsonb_array_elements(doc#>'{board,rows}') WITH ORDINALITY AS rows(r,pos)
   ),'[]'::jsonb)) ELSE doc END FROM served
$$;
COMMIT;

BEGIN;
DO $migration$
DECLARE
 def text := pg_get_functiondef('mm_fixture_delivery.payload_valid(jsonb)'::regprocedure);
 schema_text text := split_part(def,'$schema$',2);
 schema_doc jsonb := schema_text::jsonb;
 row_path text[] := '{properties,board,properties,rows,items}';
 row_schema jsonb := schema_doc #> row_path;
 info_schema jsonb;
 row_loop constant text := 'for r in select value from jsonb_array_elements(v->''board''->''rows'') loop';
BEGIN
 IF array_length(string_to_array(def,'$schema$'),1) IS DISTINCT FROM 3
 OR schema_doc#>>'{properties,cards,max}' IS DISTINCT FROM '3000'
 OR position('4194304' in def)=0
 OR NOT (schema_doc->'properties' ?& array['leans','lean_record','odds'])
 OR row_schema->'required' IS DISTINCT FROM '["f","l","n","d","t","h","a","p","q","m","g","z","pw","pd","pq","xh","xa"]'::jsonb
 OR row_schema->'properties' ? 'info'
 OR array_length(string_to_array(def,row_loop),1) IS DISTINCT FROM 2
 THEN RAISE EXCEPTION 'Unexpected effective display validator'; END IF;
 SELECT jsonb_build_object('type','object','required','[]'::jsonb,'additionalProperties',false,
   'properties',jsonb_object_agg(k,jsonb_build_object('type','number','min',0,'max',1,'nullable',false)))
 INTO info_schema FROM unnest(array['o25','o35','u35','bts']) AS keys(k);
 -- The installed walker enforces closed properties. Enforce nonempty in its board loop.
 def := replace(def,schema_text,jsonb_set(schema_doc,row_path || array['properties','info'],info_schema)::text);
 EXECUTE replace(def,row_loop,row_loop || ' if r->''info'' = ''{}''::jsonb then return false; end if;');
END
$migration$;
CREATE FUNCTION public.matchmind_display_v2(screen text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_set(mm_fixture_delivery.display(screen),'{version}','"matchmind-display/2"'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.matchmind_display_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.matchmind_display_v2(text) TO anon,authenticated;
COMMIT;
-- Ship fallback client, then set MATCHMIND_BOARD_INFO=1 on the publisher.
-- Rollback: disable the producer flag first. Retain the tolerant storage validator
-- and the v1 strip for the full lifetime of existing editions. Withdrawing v2
-- requires only DROP FUNCTION public.matchmind_display_v2(text). No payload rewrites.
