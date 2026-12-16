import argparse
import sys

from tally import count_words


def main(argv=None):
    parser = argparse.ArgumentParser(prog="tally", description="Count the words read from stdin.")
    parser.parse_args(argv)
    print(count_words(sys.stdin.read()))


if __name__ == "__main__":
    main()
