// La Comunidad se entrega en Hotmart, no en el área de miembros: estos compradores reciben otro mensaje.
// Al cambiar la fecha de entrega, actualiza también el texto de pagorst/gracias.html.
const COMUNIDAD = "b058b990-9122-4ac2-8a99-57ad10061583"; // RT-0002
export const ENTREGA = "El 4 de enero te llegará un correo de Hotmart con tu acceso. Revisa también la carpeta de spam.";

// "sola": solo compró la Comunidad · "mixta": la compró con otros productos · null: no la compró
export function compraComunidad(items) {
  const L = items || [];
  if (!L.some((i) => i.id === COMUNIDAD)) return null;
  return L.every((i) => i.id === COMUNIDAD) ? "sola" : "mixta";
}
export const sinComunidad = (items) => (items || []).filter((i) => i.id !== COMUNIDAD);
