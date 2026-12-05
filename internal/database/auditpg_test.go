package database

// In-process PostgreSQL wire-protocol fake for the audit tests. It accepts the persistence
// worker's transaction (BEGIN, CREATE TEMP TABLE, binary COPY, INSERT .. ON CONFLICT, COMMIT)
// and records the rows that were COPY'd. Connect with default_query_exec_mode=simple_protocol.

import (
	"context"
	"encoding/binary"
	"math"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/jackc/pgx/v5/pgxpool"
)

var copyColumns = []string{"time", "instrument_name", "mark_price", "underlying_price", "mark_iv", "bid_price",
	"ask_price", "delta", "gamma", "vega", "theta", "rho", "open_interest", "volume_usd"}

type copiedRow struct {
	Instrument                        string
	MarkPrice, Underlying, MarkIV     float64
	BidPrice, AskPrice, Delta, Volume float64
}

type fakePG struct {
	mu     sync.Mutex
	copied []copiedRow
	failOn string // substring of a simple query that should fail
}

func (f *fakePG) Copied() []copiedRow {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]copiedRow(nil), f.copied...)
}

func newFakePG(t *testing.T, failOn string) (*fakePG, *TimescaleDB) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakePG{failOn: failOn}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	pool, err := pgxpool.New(context.Background(),
		"postgres://audit@127.0.0.1:"+strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)+"/audit?sslmode=disable&default_query_exec_mode=simple_protocol")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close(); ln.Close() })
	return f, &TimescaleDB{Pool: pool}
}

func (f *fakePG) serve(c net.Conn) {
	defer c.Close()
	be := pgproto3.NewBackend(c, c)
	if _, err := be.ReceiveStartupMessage(); err != nil {
		return
	}
	be.Send(&pgproto3.AuthenticationOk{})
	for k, v := range map[string]string{"server_version": "16.0", "client_encoding": "UTF8",
		"standard_conforming_strings": "on", "DateStyle": "ISO, MDY", "TimeZone": "UTC", "integer_datetimes": "on"} {
		be.Send(&pgproto3.ParameterStatus{Name: k, Value: v})
	}
	be.Send(&pgproto3.BackendKeyData{ProcessID: 1, SecretKey: 1})
	be.Send(&pgproto3.ReadyForQuery{TxStatus: 'I'})
	if be.Flush() != nil {
		return
	}
	tx := byte('I')
	for {
		msg, err := be.Receive()
		if err != nil {
			return
		}
		switch m := msg.(type) {
		case *pgproto3.Parse, *pgproto3.Describe, *pgproto3.Bind, *pgproto3.Execute:
			// extended protocol used only to describe the COPY target: answer on Sync.
			if _, ok := msg.(*pgproto3.Describe); ok {
				be.Send(&pgproto3.ParseComplete{})
				be.Send(&pgproto3.ParameterDescription{})
				fields := make([]pgproto3.FieldDescription, len(copyColumns))
				for i, n := range copyColumns {
					oid := uint32(700)
					switch i {
					case 0:
						oid = 1184
					case 1:
						oid = 25
					}
					fields[i] = pgproto3.FieldDescription{Name: []byte(n), DataTypeOID: oid, DataTypeSize: -1, TypeModifier: -1}
				}
				be.Send(&pgproto3.RowDescription{Fields: fields})
			}
		case *pgproto3.Sync:
			be.Send(&pgproto3.ReadyForQuery{TxStatus: tx})
			be.Flush()
		case *pgproto3.Query:
			sql := strings.ToLower(strings.TrimSpace(m.String))
			switch {
			case f.failOn != "" && strings.Contains(sql, f.failOn):
				be.Send(&pgproto3.ErrorResponse{Severity: "ERROR", Code: "XX000", Message: "boom"})
			case strings.HasPrefix(sql, "begin"):
				tx = 'T'
				be.Send(&pgproto3.CommandComplete{CommandTag: []byte("BEGIN")})
			case strings.HasPrefix(sql, "commit"), strings.HasPrefix(sql, "rollback"):
				tx = 'I'
				be.Send(&pgproto3.CommandComplete{CommandTag: []byte("COMMIT")})
			case strings.HasPrefix(sql, "copy"):
				n := f.receiveCopy(be)
				be.Send(&pgproto3.CommandComplete{CommandTag: []byte("COPY " + strconv.Itoa(n))})
			default:
				be.Send(&pgproto3.CommandComplete{CommandTag: []byte("OK")})
			}
			be.Send(&pgproto3.ReadyForQuery{TxStatus: tx})
			if be.Flush() != nil {
				return
			}
		case *pgproto3.Terminate:
			return
		}
	}
}

func (f *fakePG) receiveCopy(be *pgproto3.Backend) int {
	cf := make([]uint16, len(copyColumns))
	for i := range cf {
		cf[i] = 1
	}
	be.Send(&pgproto3.CopyInResponse{OverallFormat: 1, ColumnFormatCodes: cf})
	be.Flush()
	var data []byte
	for {
		msg, err := be.Receive()
		if err != nil {
			return 0
		}
		switch m := msg.(type) {
		case *pgproto3.CopyData:
			data = append(data, m.Data...)
			continue
		case *pgproto3.CopyDone:
		default:
			continue
		}
		break
	}
	p := 19 // signature(11) + flags(4) + extension(4)
	n := 0
	for p+2 <= len(data) {
		cols := int(int16(binary.BigEndian.Uint16(data[p:])))
		p += 2
		if cols < 0 {
			break
		}
		var row copiedRow
		vals := make([][]byte, cols)
		for i := 0; i < cols; i++ {
			l := int(int32(binary.BigEndian.Uint32(data[p:])))
			p += 4
			if l >= 0 {
				vals[i] = data[p : p+l]
				p += l
			}
		}
		f4 := func(i int) float64 {
			if vals[i] == nil {
				return math.NaN()
			}
			return float64(math.Float32frombits(binary.BigEndian.Uint32(vals[i])))
		}
		row.Instrument = string(vals[1])
		row.MarkPrice, row.Underlying, row.MarkIV = f4(2), f4(3), f4(4)
		row.BidPrice, row.AskPrice, row.Delta, row.Volume = f4(5), f4(6), f4(7), f4(13)
		f.mu.Lock()
		f.copied = append(f.copied, row)
		f.mu.Unlock()
		n++
	}
	return n
}
