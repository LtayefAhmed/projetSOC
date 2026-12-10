const STYLE: Record<string, string> = {
  SOAP: 'border-proto-soap text-proto-soap', REST: 'border-proto-rest text-proto-rest',
  GraphQL: 'border-proto-graphql text-proto-graphql', gRPC: 'border-proto-grpc text-proto-grpc',
};

export function ProtocolBadge({ protocol }: { protocol: string }) {
  return (
    <span className={`inline-block w-[4.6rem] text-center border-2 rounded-sm px-1 text-xs font-bold ${STYLE[protocol] ?? 'border-rule text-muted'}`}>
      {protocol}
    </span>
  );
}
