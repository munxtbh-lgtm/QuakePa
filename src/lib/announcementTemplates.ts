import type { AnnouncementEventType, SeismicEvent } from '../types/seismic';

export const VOICE_TEST_PHRASE =
  'QuakePa. Sistema de monitoreo sísmico de Panamá. Nuevo evento registrado en la provincia de Chiriquí, con magnitud 5.8, profundidad 12 kilómetros.';

function formatMagnitudePhrase(ev?: Partial<SeismicEvent>): string {
  if (ev?.magnitude === null || ev?.magnitude === undefined) {
    return 'con magnitud aún no determinada';
  }
  if (ev.magnitudeType === 'Mw') {
    return `con magnitud de momento ${ev.magnitude.toFixed(1)}`;
  }
  if (ev.magnitudeType === 'ML') {
    return `con magnitud local ${ev.magnitude.toFixed(1)}`;
  }
  return `con magnitud ${ev.magnitude.toFixed(1)}`;
}

function formatLocationPhrase(ev?: Partial<SeismicEvent>): string {
  if (!ev?.province && !ev?.region) return 'en territorio panameño';
  if (ev.province && ev.province !== 'Territorio Nacional / Zona Limítrofe') {
    return `en ${ev.province}`;
  }
  return `en ${ev.region}`;
}

export function buildAnnouncementText(
  type: AnnouncementEventType,
  event?: Partial<SeismicEvent>,
  extraNote?: string
): string {
  const simPrefix = event?.isSimulated ? 'Simulación de prueba. ' : '';
  const locPhrase = formatLocationPhrase(event);
  const magPhrase = formatMagnitudePhrase(event);
  const uncertainNote =
    event?.uncertaintyKm && event.uncertaintyKm > 15
      ? ' La localización presenta incertidumbre elevada.'
      : '';

  switch (type) {
    case 'sismo_en_curso':
      return `${simPrefix}Sismo en curso ${locPhrase}, ${magPhrase}. Ondas sísmicas propagándose en Panamá.${extraNote ? ` ${extraNote}` : ''}`;
    case 'deteccion_automatica':
      return `${simPrefix}Atención. Detección automática en estación sismológica de Panamá.${extraNote ? ` ${extraNote}` : ''}`;
    case 'nuevo_evento':
      return `${simPrefix}Nuevo evento sísmico registrado ${locPhrase}, ${magPhrase}.${uncertainNote}`;
    case 'correccion_sismo':
      return `${simPrefix}${extraNote || `Se ha emitido una nueva corrección para el evento ${locPhrase}, ${magPhrase}.`}`;
    case 'sacudida_esperada':
      return `${simPrefix}¡Atención! Sacudida sísmica esperada ${locPhrase}, ${magPhrase}. ¡Agáchate, cúbrete y sujétate!${extraNote ? ` ${extraNote}` : ''}`;
    case 'localizacion_preliminar':
      return `${simPrefix}Primera localización hipocentral preliminar ${locPhrase}.${uncertainNote}`;
    case 'actualizacion_localizacion':
      return `${simPrefix}Localización hipocentral actualizada ${locPhrase}, ${magPhrase}.${uncertainNote}`;
    case 'determinacion_magnitud':
      if (event?.magnitude === null || event?.magnitude === undefined) {
        return `${simPrefix}No existe información instrumental suficiente para determinar una magnitud confiable.`;
      }
      return `${simPrefix}Magnitud preliminar estimada en ${event.magnitude.toFixed(1)} para el evento ${locPhrase}.`;
    case 'magnitud_revisada':
      return `${simPrefix}Magnitud revisada a ${event?.magnitude !== null && event?.magnitude !== undefined ? event.magnitude.toFixed(1) : ''} para el evento ${locPhrase}.${extraNote ? ` ${extraNote}` : ''}`;
    case 'asociacion_fases':
      return `${simPrefix}${extraNote || `Se han asociado nuevas fases sismológicas para el evento ${locPhrase}.`}`;
    case 'relocalizacion':
      return `${simPrefix}Evento ${locPhrase} relocalizado tras incorporar nuevas observaciones, ${magPhrase}.${uncertainNote}`;
    case 'publicacion_institucional':
      return `${simPrefix}${extraNote || `Boletín actualizado para el evento ${locPhrase} por ${event?.source || 'fuente institucional'}, ${magPhrase}.`}`;
    case 'cambio_sistema':
      return extraNote || 'Actualización operativa del sistema de monitoreo QuakePa.';
    case 'estado_estacion':
      return extraNote || 'Se ha actualizado el estado de disponibilidad de una estación sismológica.';
    case 'inicio_simulacion':
      return `Inicio de simulación en Modo de Prueba. Evento hipotético configurado ${locPhrase}, ${magPhrase}. Los datos son exclusivamente de prueba.`;
    case 'fin_simulacion':
      return 'Finalización de la simulación en Modo de Prueba. El catálogo real permanece sin modificaciones.';
  }
}
