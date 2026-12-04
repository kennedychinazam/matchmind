BEGIN;
DROP FUNCTION public.matchmind_display_v2(text);
NOTIFY pgrst,'reload schema';
COMMIT;
