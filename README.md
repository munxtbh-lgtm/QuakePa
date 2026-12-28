QuakePa

Monitor sísmico para Panamá.

QuakePa es una plataforma independiente de monitoreo sísmico enfocada exclusivamente en Panamá. Su objetivo es visualizar la actividad sísmica, procesar datos de estaciones disponibles y ofrecer información preliminar sobre los eventos detectados.

Características

- Mapa sísmico enfocado en el territorio panameño.
- Visualización de estaciones sismológicas.
- Detección y seguimiento de actividad sísmica.
- Procesamiento de fases sísmicas P y S.
- Estimaciones preliminares de magnitud, profundidad y ubicación epicentral.
- Visualización de eventos y sus respectivas correcciones.
- Información en hora local de Panamá (UTC-5).
- Integración de datos de distintas fuentes sismológicas.

Adaptación de GlobalQuake

QuakePa incorpora una adaptación en TypeScript de algoritmos del núcleo de GlobalQuake, utilizados como parte de su procesamiento sísmico.

La idea de incorporar y adaptar estos núcleos fue propuesta por Capp. Ni Isaac Vigil ni Heynner Mitra (Mer) habían planteado originalmente integrar este sistema en QuakePa.

Se reconoce la procedencia de los algoritmos de GlobalQuake y la contribución de quienes participaron en la propuesta de su incorporación. Esta adaptación forma parte del procesamiento de QuakePa, pero no significa que QuakePa sea una versión de GlobalQuake.

Fuentes de datos

QuakePa utiliza información procedente de fuentes y redes sismológicas externas, entre ellas:

- Raspberry Shake.
- USGS.
- EMSC.
- Servicios FDSN.
- Información disponible de fuentes sismológicas oficiales.

Las estaciones Raspberry Shake utilizadas pertenecen y son operadas por terceros. No son propiedad de QuakePa ni fueron instaladas por su equipo.

La disponibilidad de los datos depende de las respectivas redes y servicios externos.

Advertencias

QuakePa es una herramienta independiente y experimental de monitoreo sísmico.

Sus resultados pueden contener errores o incertidumbres en la magnitud, profundidad y ubicación de los epicentros. Las estimaciones automáticas son preliminares y pueden cambiar cuando se recibe información adicional.

QuakePa no predice terremotos y no sustituye los boletines, informes ni comunicados de los organismos oficiales.

Para información confirmada, se recomienda consultar siempre las fuentes institucionales correspondientes.

Desarrollo y créditos

QuakePa forma parte de PZCAM, una comunidad enfocada en el seguimiento y la divulgación de la actividad sísmica.

Desarrolladores principales:

- Heynner Mitra (Mer).
- Isaac Vigil.

Colaboraciones:

- Capp: propuesta de incorporación de algoritmos adaptados del núcleo de GlobalQuake.

El desarrollo de QuakePa es un trabajo colaborativo. Se reconoce tanto el trabajo de desarrollo como las ideas y contribuciones que ayudaron a dar forma al proyecto.

Inspiración

QuakePa toma como referencia e inspiración proyectos y herramientas como:

- GlobalQuake.
- JQuake.
- Scratch.

Estado del proyecto

QuakePa se encuentra en desarrollo y mejora continua. Sus funciones, algoritmos y estimaciones pueden cambiar entre versiones.

Proyecto independiente, desarrollado con enfoque en la actividad sísmica de Panamá.
