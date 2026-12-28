-- Webhooks salientes: avisan a sistemas externos cuando cambia una venta.
-- Los envíos se crean con disparadores sobre ventas y solicitudes_devolucion, así cubren Wompi, el panel y los reembolsos.
-- Solo agrega: no modifica tablas ni funciones existentes. Las ventas anteriores no generan envíos.

create table public.webhooks (
  id uuid primary key default gen_random_uuid(),
  nombre text not null check (length(trim(nombre)) between 2 and 80),
  producto_id uuid references public.productos(id),          -- null = todos los productos
  url text not null check (length(url) <= 1000 and url ~ '^https://[^\s/@]+\.[^\s/@]+(/\S*)?$'),
  version text not null default '2.0.0' check (version in ('2.0.0')),
  eventos text[] not null check (cardinality(eventos) > 0 and eventos <@ array[
    'PURCHASE_PENDING','PURCHASE_APPROVED','PURCHASE_CANCELED','PURCHASE_PROTEST','PURCHASE_REFUNDED']),
  activo boolean not null default true,
  secreto text not null default ('whsec_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')),
  creado timestamptz not null default now()
);
create index webhooks_producto_idx on public.webhooks (producto_id);
alter table public.webhooks enable row level security;
revoke all on public.webhooks from anon, authenticated;
grant select, insert, update, delete on public.webhooks to authenticated;
create policy webhooks_admin on public.webhooks for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

create table public.webhook_envios (
  id uuid primary key default gen_random_uuid(),
  webhook_id uuid not null references public.webhooks(id) on delete cascade,
  evento text not null,
  prueba boolean not null default false,
  referencia text,
  payload jsonb not null,
  estado text not null default 'pendiente' check (estado in ('pendiente','tomado','entregado','fallido')),
  intentos int not null default 0,
  proximo timestamptz not null default now(),                -- pendiente: cuándo se intenta; tomado: cuándo vence la reserva
  http int,
  respuesta text,
  creado timestamptz not null default now(),
  actualizado timestamptz not null default now()
);
create index webhook_envios_historial_idx on public.webhook_envios (webhook_id, creado desc);
create index webhook_envios_turno_idx on public.webhook_envios (proximo) where estado in ('pendiente','tomado');
create index webhook_envios_creado_idx on public.webhook_envios (creado);
alter table public.webhook_envios enable row level security;
revoke all on public.webhook_envios from anon, authenticated;
grant select on public.webhook_envios to authenticated;
create policy webhook_envios_admin on public.webhook_envios for select to authenticated
  using ((select public.es_admin()));

-- Cuerpo del aviso. p_extra: datos propios del evento (reembolso o solicitud).
create function privado.webhook_payload(p_id uuid, p_w public.webhooks, p_evento text, v public.ventas, p_prueba boolean, p_extra jsonb)
 returns jsonb language sql stable set search_path to ''
as $function$
  with prods as (
    select coalesce(jsonb_agg(jsonb_build_object('id', i->>'id', 'code', i->>'codigo', 'name', i->>'nombre',
             'price', (i->>'precio')::numeric, 'quantity', coalesce((i->>'cantidad')::int, 1),
             'is_order_bump', coalesce((i->>'bump')::boolean, false)) order by o), '[]'::jsonb) as lista
      from jsonb_array_elements(coalesce(v.items, '[]'::jsonb)) with ordinality x(i, o)
  )
  select jsonb_build_object(
    'id', p_id, 'creation_date', floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
    'event', p_evento, 'version', p_w.version, 'test', p_prueba,
    'data', jsonb_build_object(
      'product', coalesce((select q from jsonb_array_elements(lista) q where q->>'id' = p_w.producto_id::text limit 1), lista->0),
      'products', lista,
      'buyer', jsonb_build_object('name', v.nombre, 'email', v.email, 'checkout_phone', v.telefono,
        'document_type', v.tipo_doc, 'document', v.documento),
      'purchase', jsonb_build_object('transaction', v.referencia, 'status', v.estado,
        'order_date', floor(extract(epoch from v.creado) * 1000)::bigint,
        'price', jsonb_build_object('value', v.total, 'currency_value', 'COP'),
        'payment', jsonb_build_object('type', v.metodo, 'installments_number', coalesce(v.cuotas, 1)),
        'coupon', v.cupon, 'page', v.pagina_slug, 'seller', v.vendedor)
    ) || coalesce(p_extra, '{}'::jsonb))
  from prods;
$function$;

create function privado.webhook_encolar(p_evento text, v public.ventas, p_extra jsonb default null)
 returns void language plpgsql security definer set search_path to ''
as $function$
declare w public.webhooks; nid uuid;
begin
  for w in select * from public.webhooks x where x.activo and p_evento = any (x.eventos)
      and (x.producto_id is null or exists (select 1 from jsonb_array_elements(coalesce(v.items, '[]'::jsonb)) i where i->>'id' = x.producto_id::text))
  loop
    nid := gen_random_uuid();
    insert into public.webhook_envios (id, webhook_id, evento, referencia, payload)
    values (nid, w.id, p_evento, v.referencia, privado.webhook_payload(nid, w, p_evento, v, false, p_extra));
  end loop;
end $function$;

-- Un fallo al preparar un aviso nunca debe impedir que se registre un pago: se anota en el log y sigue.
create function privado.webhook_venta() returns trigger language plpgsql security definer set search_path to ''
as $function$
declare ev text; extra jsonb; ult jsonb;
begin
  begin
    if tg_op = 'INSERT' then
      ev := case new.estado when 'PENDING' then 'PURCHASE_PENDING' when 'APPROVED' then 'PURCHASE_APPROVED' end;
    else
      ult := new.reembolso->'historial'->-1;
      if (new.reembolso->>'estado' = 'HECHO'
            and coalesce(jsonb_array_length(new.reembolso->'historial'), 0) > coalesce(jsonb_array_length(old.reembolso->'historial'), 0))
         or (new.estado = 'REFUNDED' and old.estado <> 'REFUNDED') then
        ev := 'PURCHASE_REFUNDED';
        extra := jsonb_build_object('refund', jsonb_build_object(
          'value', case when new.reembolso->>'estado' = 'HECHO' then (ult->>'monto')::numeric end,
          'reason', case when new.reembolso->>'estado' = 'HECHO' then ult->>'motivo' end,
          'access_removed', new.estado = 'REFUNDED'));
      elsif new.estado is distinct from old.estado then
        ev := case when new.estado = 'APPROVED' and old.estado <> 'REFUNDED' then 'PURCHASE_APPROVED'
                   when new.estado in ('DECLINED','ERROR','VOIDED') then 'PURCHASE_CANCELED' end;
      end if;
    end if;
    if ev is not null then perform privado.webhook_encolar(ev, new, extra); end if;
  exception when others then
    raise warning 'webhook_venta %: %', new.referencia, sqlerrm;
  end;
  return null;
end $function$;
create trigger webhook_venta after insert or update of estado, reembolso on public.ventas
  for each row execute function privado.webhook_venta();

create function privado.webhook_solicitud() returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v public.ventas;
begin
  begin
    select * into v from public.ventas where id = new.venta_id;
    if found then
      perform privado.webhook_encolar('PURCHASE_PROTEST', v, jsonb_build_object('refund_request', jsonb_build_object('reason', new.motivo)));
    end if;
  exception when others then
    raise warning 'webhook_solicitud %: %', new.id, sqlerrm;
  end;
  return null;
end $function$;
create trigger webhook_solicitud after insert on public.solicitudes_devolucion
  for each row execute function privado.webhook_solicitud();

revoke all on function privado.webhook_payload(uuid, public.webhooks, text, public.ventas, boolean, jsonb),
  privado.webhook_encolar(text, public.ventas, jsonb), privado.webhook_venta(), privado.webhook_solicitud() from public;

-- Prueba desde el panel: crea un envío con un comprador ficticio y lo entrega al servidor para enviarlo de inmediato.
create function public.admin_webhook_probar(p_webhook uuid, p_evento text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare w public.webhooks; v public.ventas; nid uuid := gen_random_uuid(); p public.productos; cuerpo jsonb; extra jsonb;
begin
  if not public.es_admin() then raise exception 'no autorizado' using errcode = '42501'; end if;
  select * into w from public.webhooks where id = p_webhook;
  if not found then raise exception 'Webhook no encontrado'; end if;
  if not w.activo then raise exception 'Activa el webhook para enviar una prueba'; end if;
  if not coalesce(p_evento = any (w.eventos), false) then raise exception 'Ese evento no está seleccionado en el webhook'; end if;
  select * into p from public.productos where w.producto_id is null or id = w.producto_id order by creado limit 1;
  v.referencia := 'PRUEBA-' || upper(left(replace(nid::text, '-', ''), 10));
  v.estado := case p_evento when 'PURCHASE_PENDING' then 'PENDING' when 'PURCHASE_CANCELED' then 'DECLINED' when 'PURCHASE_REFUNDED' then 'REFUNDED' else 'APPROVED' end;
  v.metodo := 'CARD'; v.cuotas := 1; v.total := coalesce(p.precio, 100000); v.pagina_slug := 'prueba'; v.creado := now();
  v.nombre := 'Comprador de Prueba'; v.email := 'prueba@example.com'; v.telefono := '3000000000'; v.tipo_doc := 'CC'; v.documento := '1234567890';
  v.items := jsonb_build_array(jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nombre', coalesce(p.nombre, 'Producto de prueba'), 'precio', v.total, 'cantidad', 1, 'bump', false));
  extra := case p_evento
    when 'PURCHASE_REFUNDED' then jsonb_build_object('refund', jsonb_build_object('value', v.total, 'reason', 'Reembolso de prueba', 'access_removed', true))
    when 'PURCHASE_PROTEST' then jsonb_build_object('refund_request', jsonb_build_object('reason', 'Solicitud de prueba')) end;
  cuerpo := privado.webhook_payload(nid, w, p_evento, v, true, extra);
  insert into public.webhook_envios (id, webhook_id, evento, prueba, referencia, payload, estado, intentos, proximo)
  values (nid, w.id, p_evento, true, v.referencia, cuerpo, 'tomado', 1, now() + interval '2 minutes');
  return jsonb_build_object('id', nid, 'url', w.url, 'secreto', w.secreto, 'evento', p_evento, 'prueba', true, 'payload', cuerpo);
end $function$;

-- Reenvío manual de un aviso real.
create function public.admin_webhook_reenviar(p_envio uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare e public.webhook_envios; w public.webhooks;
begin
  if not public.es_admin() then raise exception 'no autorizado' using errcode = '42501'; end if;
  select * into e from public.webhook_envios where id = p_envio for update;
  if not found then raise exception 'Envío no encontrado'; end if;
  if e.prueba then raise exception 'Envía una prueba nueva'; end if;
  if e.estado = 'tomado' and e.proximo > now() then raise exception 'Ese aviso se está enviando en este momento'; end if;
  select * into w from public.webhooks where id = e.webhook_id;
  if not w.activo then raise exception 'Activa el webhook para reenviar'; end if;
  update public.webhook_envios set estado = 'tomado', intentos = intentos + 1, proximo = now() + interval '2 minutes', actualizado = now() where id = e.id;
  return jsonb_build_object('id', e.id, 'url', w.url, 'secreto', w.secreto, 'evento', e.evento, 'prueba', false, 'payload', e.payload);
end $function$;

-- Toma un lote para enviar. Si un proceso se cae, la reserva vence a los 2 minutos y se retoma.
create function public.srv_webhooks_tomar(p_secret text, p_limite int default 20)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare r jsonb;
begin
  perform privado.verificar(p_secret);
  delete from public.webhook_envios where creado < now() - interval '60 days';  -- contiene datos personales
  update public.webhook_envios set estado = 'fallido', respuesta = coalesce(respuesta, 'El envío se interrumpió.'), actualizado = now()
   where estado = 'tomado' and proximo <= now() and (prueba or intentos >= 7);
  with turno as (
    select e.id from public.webhook_envios e join public.webhooks w on w.id = e.webhook_id
     where e.estado in ('pendiente','tomado') and e.proximo <= now() and w.activo and not e.prueba
     order by e.proximo limit least(greatest(p_limite, 1), 50) for update of e skip locked
  ), tomados as (
    update public.webhook_envios e set estado = 'tomado', intentos = e.intentos + 1, proximo = now() + interval '2 minutes', actualizado = now()
      from turno where e.id = turno.id returning e.*
  )
  select jsonb_agg(jsonb_build_object('id', t.id, 'url', w.url, 'secreto', w.secreto, 'evento', t.evento, 'prueba', false, 'payload', t.payload))
    into r from tomados t join public.webhooks w on w.id = t.webhook_id;
  return coalesce(r, '[]'::jsonb);
end $function$;

-- Reintentos: 1, 4, 16 y 64 minutos, y luego cada 4 horas; máximo 7 intentos.
create function public.srv_webhook_cerrar(p_secret text, p_id uuid, p_ok boolean, p_http int, p_respuesta text)
 returns text language plpgsql security definer set search_path to ''
as $function$
declare s text;
begin
  perform privado.verificar(p_secret);
  update public.webhook_envios set
    estado = case when p_ok then 'entregado' when prueba or intentos >= 7 then 'fallido' else 'pendiente' end,
    proximo = now() + least(interval '4 hours', interval '1 minute' * power(4, least(intentos - 1, 5))),
    http = p_http, respuesta = left(p_respuesta, 500), actualizado = now()
   where id = p_id and estado = 'tomado' returning estado into s;
  return s;
end $function$;

revoke all on function public.admin_webhook_probar(uuid, text), public.admin_webhook_reenviar(uuid),
  public.srv_webhooks_tomar(text, int), public.srv_webhook_cerrar(text, uuid, boolean, int, text) from public, anon, authenticated;
grant execute on function public.admin_webhook_probar(uuid, text), public.admin_webhook_reenviar(uuid) to authenticated;
grant execute on function public.srv_webhooks_tomar(text, int), public.srv_webhook_cerrar(text, uuid, boolean, int, text) to anon, service_role;
