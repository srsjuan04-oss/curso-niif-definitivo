-- Código único por producto y varios precios por producto.
-- Solo agrega: la versión anterior de la plataforma y del checkout sigue funcionando con este esquema.

-- 1) Código del producto: RT-0001, RT-0002… Automático si no se escribe uno.
create sequence public.productos_codigo_seq;
revoke all on sequence public.productos_codigo_seq from public, anon;
grant usage on sequence public.productos_codigo_seq to authenticated, service_role;

alter table public.productos add column codigo text;

update public.productos p set codigo = 'RT-' || lpad(o.n::text, 4, '0')
  from (select id, row_number() over (order by creado, id) as n from public.productos) o
 where o.id = p.id;
select setval('public.productos_codigo_seq', (select count(*) + 1 from public.productos), false);

-- Salta los códigos que ya se hayan escrito a mano.
create function public.siguiente_codigo_producto() returns text
language plpgsql volatile set search_path to '' as $$
declare c text;
begin
  loop
    c := 'RT-' || lpad(nextval('public.productos_codigo_seq')::text, 4, '0');
    exit when not exists (select 1 from public.productos where codigo = c);
  end loop;
  return c;
end $$;
revoke all on function public.siguiente_codigo_producto() from public, anon;
grant execute on function public.siguiente_codigo_producto() to authenticated, service_role;

alter table public.productos
  alter column codigo set default public.siguiente_codigo_producto(),
  alter column codigo set not null,
  add constraint productos_codigo_key unique (codigo),
  add constraint productos_codigo_check check (codigo ~ '^[A-Z0-9][A-Z0-9-]{1,29}$');

-- 2) Precios adicionales. El precio principal sigue en productos.precio.
create table public.producto_precios (
  id uuid primary key default gen_random_uuid(),
  producto_id uuid not null references public.productos(id) on delete cascade,
  nombre text not null check (length(nombre) between 2 and 80),
  precio integer not null check (precio >= 1500),
  precio_antes integer check (precio_antes is null or precio_antes > 0),
  creado timestamptz not null default now()
);
create index producto_precios_producto_idx on public.producto_precios (producto_id);
alter table public.producto_precios enable row level security;
revoke all on public.producto_precios from anon;
grant select, insert, update, delete on public.producto_precios to authenticated;
create policy producto_precios_admin on public.producto_precios for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

-- 3) Precio que cobra cada página (null = precio principal). No se puede borrar un precio en uso.
alter table public.paginas add column precio_id uuid references public.producto_precios(id);
create index paginas_precio_idx on public.paginas (precio_id);

-- 4) El checkout recibe el precio elegido en la página. Los adicionales usan su precio principal.
create or replace function public.pagina_publica(p_slug text)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select jsonb_build_object(
    'slug', pg.slug,
    'tipo', pg.tipo,
    'imagenes', pg.imagenes,
    'evento', case when pg.tipo = 'evento' then pg.evento || jsonb_build_object(
        'disponibles', case
          when p.presencial and p.entradas is not null then greatest(0, p.entradas - privado.entradas_ocupadas(p.id))
          when (pg.evento->>'cupos') ~ '^\d+$' then greatest(0, (pg.evento->>'cupos')::int - privado.cupos_ocupados(pg.slug)) end)
      end,
    'producto', jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nombre', p.nombre, 'imagen', p.imagen,
      'precio_id', pp.id,
      'precio', coalesce(pp.precio, p.precio),
      'precio_antes', case when pp.id is null then p.precio_antes else pp.precio_antes end),
    'bumps', case when pg.tipo = 'evento' then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'codigo', b.codigo, 'nombre', b.nombre, 'precio', b.precio, 'precio_antes', b.precio_antes, 'imagen', b.imagen) order by x.ord)
      from unnest(pg.bump_ids) with ordinality as x(id, ord)
      join public.productos b on b.id = x.id
      where b.id <> pg.producto_id
    ), '[]'::jsonb) end,
    'bump', case when pg.tipo = 'evento' then null else (
      select jsonb_build_object('id', b.id, 'codigo', b.codigo, 'nombre', b.nombre, 'precio', b.precio, 'precio_antes', b.precio_antes, 'imagen', b.imagen)
      from public.productos b where b.id = coalesce(pg.bump_ids[1], pg.bump_id)) end
  )
  from public.paginas pg
  join public.productos p on p.id = pg.producto_id
  left join public.producto_precios pp on pp.id = pg.precio_id and pp.producto_id = pg.producto_id
  where pg.slug = p_slug and pg.publicada;
$function$;
