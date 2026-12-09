// Datos de la empresa que aparecen en los términos y la política de datos.
// Completa nit, direccion y ciudad: mientras estén vacíos, esas líneas no se muestran.
window.EMPRESA = {
  razon: 'RETO TRIBUTARIO SAS',
  nit: '901.672.090-4',
  direccion: 'Calle 21 # 33-40, Pradera Hacienda Campestre, casa 26',
  ciudad: '',
  correo: 'cursos@retotributario.co',
  whatsapp: '316 270 8405',
  web: 'www.retotributario.co'
};
document.addEventListener('DOMContentLoaded', function(){
  var E = window.EMPRESA;
  document.querySelectorAll('[data-e]').forEach(function(el){
    var v = E[el.dataset.e];
    if (v) el.textContent = v;
    else { var row = el.closest('[data-opt]'); if (row) row.remove(); else el.textContent = ''; }
  });
});
