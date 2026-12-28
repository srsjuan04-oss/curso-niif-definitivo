-- Cola de tareas posteriores a una compra aprobada: correo de acceso y borrador en Alegra.
-- Respeta los límites de cada servicio (Resend 10/s, Alegra 150 solicitudes/min) y reintenta sola.
-- Solo entran ventas nuevas: las anteriores a esta migración no se facturan ni se notifican de nuevo.

create table privado.tareas (
  id bigint generated always as identity primary key,
  referencia text not null references public.ventas (referencia) on delete cascade,
  tipo text not null check (tipo in ('correo', 'alegra')),
  estado text not null default 'pendiente' check (estado in ('pendiente', 'tomada', 'hecha', 'fallida')),
  intentos int not null default 0,
  proximo timestamptz not null default now(),   -- pendiente: cuándo se puede intentar; tomada: cuándo se da por abandonada
  error text,
  creado timestamptz not null default now(),
  actualizado timestamptz not null default now(),
  unique (referencia, tipo)
);
create index tareas_turno_idx on privado.tareas (tipo, proximo, id) where estado in ('pendiente', 'tomada');
alter table privado.tareas enable row level security;

-- Ritmo por servicio: un turno cada "intervalo". "exclusivo": una sola tarea a la vez.
create table privado.ritmo (
  tipo text primary key,
  intervalo interval not null,
  reserva interval not null,
  exclusivo boolean not null default false,
  siguiente timestamptz not null default now()
);
alter table privado.ritmo enable row level security;
insert into privado.ritmo (tipo, intervalo, reserva, exclusivo) values
  ('correo', '200 milliseconds', '2 minutes', false),  -- 5 por segundo: deja margen para recuperar contraseñas
  ('alegra', '2400 milliseconds', '3 minutes', true);  -- 25 ventas por minuto (~100 solicitudes)

-- La contraseña temporal se muestra una sola vez en pantalla, pero debe seguir disponible hasta que salga el correo.
alter table privado.credenciales add column mostrada timestamptz;

create or replace function public.srv_tareas_encolar(p_secret text, p_referencia text)
 returns boolean language plpgsql security definer set search_path to ''
as $function$
declare n int;
begin
  perform privado.verificar(p_secret);
  insert into privado.tareas (referencia, tipo)
  select v.referencia, t.tipo
    from public.ventas v cross join (values ('correo'), ('alegra')) t(tipo)
   where v.referencia = p_referencia and v.estado = 'APPROVED'
     and case t.tipo when 'correo' then v.correo_enviado is null else v.factura is null end
  on conflict (referencia, tipo) do nothing;
  get diagnostics n = row_count;
  return n > 0;
end $function$;

-- Entrega la siguiente tarea si hay turno: {tarea}, {esperar_ms} o {vacia}.
create or replace function public.srv_tareas_tomar(p_secret text, p_tipo text, p_referencia text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare r privado.ritmo; t privado.tareas; ahora timestamptz; peso int;
begin
  perform privado.verificar(p_secret);
  select * into r from privado.ritmo where tipo = p_tipo for update skip locked;
  if not found then return jsonb_build_object('esperar_ms', 100); end if;
  ahora := clock_timestamp();
  select * into t from privado.tareas
   where tipo = p_tipo and estado in ('pendiente', 'tomada') and proximo <= ahora
     and (p_referencia is null or referencia = p_referencia)
   order by proximo, id limit 1 for update skip locked;
  if not found then return jsonb_build_object('vacia', true); end if;
  if r.siguiente > ahora then
    return jsonb_build_object('esperar_ms', ceil(extract(epoch from r.siguiente - ahora) * 1000)::int);
  end if;
  if r.exclusivo and exists (select 1 from privado.tareas x where x.tipo = p_tipo and x.estado = 'tomada' and x.proximo > ahora) then
    return jsonb_build_object('esperar_ms', 300);
  end if;
  -- Un evento con varias entradas puede enviar varios correos: ocupa varios turnos.
  select case when p_tipo = 'correo' then greatest(1, cantidad) else 1 end into peso from public.ventas where referencia = t.referencia;
  update privado.ritmo set siguiente = ahora + intervalo * coalesce(peso, 1) where tipo = p_tipo;
  update privado.tareas set estado = 'tomada', proximo = ahora + r.reserva, actualizado = ahora where id = t.id;
  return jsonb_build_object('tarea', jsonb_build_object('id', t.id, 'referencia', t.referencia, 'intentos', t.intentos));
end $function$;

-- Cierra una tarea. p_esperar (segundos): el servicio pidió esperar; pausa a todos y no cuenta como intento.
create or replace function public.srv_tareas_cerrar(p_secret text, p_id bigint, p_ok boolean, p_error text default null, p_esperar int default null)
 returns text language plpgsql security definer set search_path to ''
as $function$
declare t privado.tareas; n int; nuevo text;
begin
  perform privado.verificar(p_secret);
  select * into t from privado.tareas where id = p_id for update;
  if not found then return null; end if;
  if p_ok and t.tipo = 'alegra' and exists (select 1 from public.ventas where referencia = t.referencia and factura->>'estado' = 'procesando') then
    -- Otro proceso la tomó y no terminó: se revisa cuando venza su reserva de 5 minutos.
    update privado.tareas set estado = 'pendiente', proximo = now() + interval '5 minutes', actualizado = now() where id = t.id;
    return 'pendiente';
  end if;
  if p_ok then
    update privado.tareas set estado = 'hecha', error = null, actualizado = now() where id = t.id;
    if t.tipo = 'correo' then
      update public.ventas set correo_enviado = now() where referencia = t.referencia and correo_enviado is null;
      delete from privado.credenciales c using public.ventas v
       where v.referencia = t.referencia and c.email = v.email and c.mostrada is not null;
    end if;
    return 'hecha';
  end if;
  n := t.intentos + case when p_esperar is null then 1 else 0 end;
  nuevo := case when n >= 12 or t.creado < now() - interval '7 days' then 'fallida' else 'pendiente' end;
  update privado.tareas set estado = nuevo, intentos = n, error = left(p_error, 400), actualizado = now(),
    proximo = now() + case when p_esperar is not null then make_interval(secs => p_esperar)
                           else least(interval '1 hour', interval '30 seconds' * power(2, n)) end
   where id = t.id;
  if p_esperar is not null then
    update privado.ritmo set siguiente = greatest(siguiente, now() + make_interval(secs => p_esperar)) where tipo = t.tipo;
  end if;
  return nuevo;
end $function$;

revoke execute on function public.srv_tareas_encolar(text, text), public.srv_tareas_tomar(text, text, text), public.srv_tareas_cerrar(text, bigint, boolean, text, int) from public, authenticated;
grant execute on function public.srv_tareas_encolar(text, text), public.srv_tareas_tomar(text, text, text), public.srv_tareas_cerrar(text, bigint, boolean, text, int) to anon, service_role;

-- Si el correo se reintenta, la cuenta ya existe: se devuelve la misma contraseña temporal mientras el alumno no la haya cambiado.
create or replace function public.srv_dar_acceso(p_secret text, p_referencia text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v record; pw text;
begin
  perform privado.verificar(p_secret);
  select email, nombre, estado, items, pagina_slug into v from public.ventas where referencia = p_referencia;
  if v is null or v.estado <> 'APPROVED' then return jsonb_build_object('ok', false); end if;
  if exists (select 1 from public.paginas pg where pg.slug = v.pagina_slug and pg.tipo = 'evento') then
    return jsonb_build_object('ok', true, 'evento', true, 'email', v.email, 'nombre', v.nombre, 'items', v.items);
  end if;
  -- El webhook y la página de gracias pueden llegar a la vez: la cuenta se crea una sola vez.
  perform pg_advisory_xact_lock(hashtextextended('acceso:' || v.email, 0));
  if exists (select 1 from auth.users u where lower(u.email) = v.email) then
    select c.password_temporal into pw from privado.credenciales c join auth.users u on lower(u.email) = c.email
     where c.email = v.email and c.creado > now() - interval '7 days'
       and coalesce((u.raw_user_meta_data ->> 'debe_cambiar')::boolean, false);
    return jsonb_strip_nulls(jsonb_build_object('ok', true, 'nuevo', false, 'password', pw, 'email', v.email, 'nombre', v.nombre, 'items', v.items));
  end if;
  pw := privado.clave_nueva();
  perform privado.crear_usuario(v.email, v.nombre, pw);
  insert into privado.credenciales (email, password_temporal) values (v.email, pw)
    on conflict (email) do update set password_temporal = excluded.password_temporal, creado = now(), mostrada = null;
  return jsonb_build_object('ok', true, 'nuevo', true, 'password', pw, 'email', v.email, 'nombre', v.nombre, 'items', v.items);
end $function$;

create or replace function public.srv_mostrar_credencial(p_secret text, p_referencia text)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v record; c record; a jsonb;
begin
  perform privado.verificar(p_secret);
  a := public.srv_dar_acceso(p_secret, p_referencia);
  select email, estado, asistentes, correo_enviado into v from public.ventas where referencia = p_referencia;
  if v is null or v.estado <> 'APPROVED' then return jsonb_build_object('ok', false); end if;
  if coalesce((a->>'evento')::boolean, false) then
    return jsonb_build_object('ok', true, 'evento', true, 'email', v.email, 'asistentes', v.asistentes);
  end if;
  update privado.credenciales set mostrada = now()
   where email = v.email and mostrada is null and creado > now() - interval '7 days' returning * into c;
  if c is not null then
    if v.correo_enviado is not null then delete from privado.credenciales where email = v.email; end if;
    return jsonb_build_object('ok', true, 'email', v.email, 'nuevo', true, 'password', c.password_temporal);
  end if;
  return jsonb_build_object('ok', true, 'email', v.email, 'nuevo', false,
    'debe_cambiar', coalesce((select (u.raw_user_meta_data ->> 'debe_cambiar')::boolean from auth.users u where lower(u.email) = v.email), false));
end $function$;
