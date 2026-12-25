# WSDL de los servicios web de la DIAN

Copia de referencia (no se usa en tiempo de ejecución) del WSDL público de
`WcfDianCustomerServices`, descargado el 25/12/2026 de:

- Habilitación: `https://vpfe-hab.dian.gov.co/WcfDianCustomerServices.svc?wsdl` → `habilitacion.wsdl`
- Producción: `https://vpfe.dian.gov.co/WcfDianCustomerServices.svc?wsdl` → `produccion.wsdl`
- Enlace y política WS-Security (`?wsdl=wsdl0`) → `binding-policy.wsdl`
- Esquemas de las operaciones usadas (`?xsd=xsd0`, `xsd3`, `xsd5`, `xsd6`) → `xsd*.xsd`

El Anexo Técnico 1.9 (sección 7) describe las operaciones, pero no trae las URL:
remite al catálogo de participantes. Las URL de `endpoints.ts` salen de
`soap12:address` de estos WSDL. La política (`binding-policy.wsdl`) exige HTTPS,
Timestamp, un `X509Token` que endosa el mensaje y la firma del encabezado
`wsa:To`; el anexo (suplemento F, ilustración 5) indica BinarySecurityToken,
RSA-SHA256, C14N exclusiva y SHA-256.
