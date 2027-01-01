# TLS test fixture — test use only

`api.example.com-cert.pem` / `api.example.com-key.pem` are a self-signed
certificate (SAN `api.example.com`, 100-year validity) generated once with
openssl solely for the production-transport unit tests in
`tests/unit/main/modulepack-network.test.ts`, which run a local
`node:https` server on 127.0.0.1.

**テスト専用。** This key pair must never be used outside tests: it is
committed to the repository, so the private key is public by definition.
Production code never reads these files; the test passes the certificate
as a `ca` override to `createHttpsTransport`, an option that is not part
of the public `createModulePackNetwork` options.

Regenerate (only if expired or the SAN must change):

```
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout api.example.com-key.pem -out api.example.com-cert.pem \
  -days 36500 -subj "/CN=api.example.com" \
  -addext "subjectAltName=DNS:api.example.com"
```
