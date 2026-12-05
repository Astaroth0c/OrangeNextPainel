//go:build !npgpu || !linux || !(amd64 || arm64)

package main

// newNVDEC: only nexstream-gpu (build tag npgpu) carries the GPU decoder
func newNVDEC() (frameDecoder, bool) { return nil, false }
