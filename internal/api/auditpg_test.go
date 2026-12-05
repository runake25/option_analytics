package api

// A tiny in-process PostgreSQL wire-protocol server for the audit tests. It answers every
// simple-protocol query with canned rows (or an error) so the history handler can be
// exercised end to end without a database. Connect with default_query_exec_mode=simple_protocol.

import (
	"context"
	"net"
	"strconv"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	oidFloat8      = 701
	oidTimestamptz = 1184
)

type fakePGResult struct {
	cols  []pgproto3.FieldDescription
	rows  [][][]byte // nil value = SQL NULL
	error string     // non-empty: reply with an ErrorResponse carrying this message
}

type fakePG struct {
	ln      net.Listener
	mu      sync.Mutex
	queries []string
	handler func(sql string) fakePGResult
}

func newFakePG(t *testing.T, handler func(sql string) fakePGResult) (*fakePG, *pgxpool.Pool) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakePG{ln: ln, handler: handler}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	addr := ln.Addr().(*net.TCPAddr)
	pool, err := pgxpool.New(context.Background(),
		"postgres://audit@127.0.0.1:"+strconv.Itoa(addr.Port)+"/audit?sslmode=disable&default_query_exec_mode=simple_protocol")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close(); ln.Close() })
	return f, pool
}

func (f *fakePG) Queries() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.queries...)
}

func (f *fakePG) serve(c net.Conn) {
	defer c.Close()
	be := pgproto3.NewBackend(c, c)
	if _, err := be.ReceiveStartupMessage(); err != nil {
		return
	}
	be.Send(&pgproto3.AuthenticationOk{})
	for k, v := range map[string]string{
		"server_version": "16.0", "client_encoding": "UTF8", "standard_conforming_strings": "on",
		"DateStyle": "ISO, MDY", "TimeZone": "UTC", "integer_datetimes": "on",
	} {
		be.Send(&pgproto3.ParameterStatus{Name: k, Value: v})
	}
	be.Send(&pgproto3.BackendKeyData{ProcessID: 1, SecretKey: 1})
	be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
	if be.Flush() != nil {
		return
	}
	for {
		msg, err := be.Receive()
		if err != nil {
			return
		}
		switch m := msg.(type) {
		case *pgproto3.Query:
			f.mu.Lock()
			f.queries = append(f.queries, m.String)
			f.mu.Unlock()
			res := f.handler(m.String)
			if res.error != "" {
				be.Send(&pgproto3.ErrorResponse{Severity: "ERROR", Code: "42P01", Message: res.error})
			} else {
				be.Send(&pgproto3.RowDescription{Fields: res.cols})
				for _, r := range res.rows {
					be.Send(&pgproto3.DataRow{Values: r})
				}
				be.Send(&pgproto3.CommandComplete{CommandTag: []byte("SELECT " + strconv.Itoa(len(res.rows)))})
			}
			be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
			if be.Flush() != nil {
				return
			}
		case *pgproto3.Terminate:
			return
		}
	}
}

// historyColumns matches the 14 columns the history handler scans.
func historyColumns() []pgproto3.FieldDescription {
	names := []string{"time", "mark_price", "underlying_price", "mark_iv", "delta", "gamma", "vega", "theta",
		"open_interest", "volume_usd", "mark_price_z", "mark_iv_z", "delta_z", "open_interest_z"}
	cols := make([]pgproto3.FieldDescription, len(names))
	for i, n := range names {
		oid := uint32(oidFloat8)
		if i == 0 {
			oid = oidTimestamptz
		}
		cols[i] = pgproto3.FieldDescription{Name: []byte(n), DataTypeOID: oid, DataTypeSize: 8, TypeModifier: -1}
	}
	return cols
}

// historyRow builds one row; a nil entry in vals is NULL. vals is the 13 float columns after time.
func historyRow(ts string, vals ...*string) [][]byte {
	row := [][]byte{[]byte(ts)}
	for _, v := range vals {
		if v == nil {
			row = append(row, nil)
		} else {
			row = append(row, []byte(*v))
		}
	}
	return row
}

func s(v string) *string { return &v }
