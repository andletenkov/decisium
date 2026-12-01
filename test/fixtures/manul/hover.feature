@url:http://127.0.0.1:4791/hover.html
Feature: A pointer moves first, then acts on what is under it

  Scenario: A link that replaces itself on hover
    When I click the "Swap me" link
    Then I should see "clicked"

  Scenario: A double-click on a link that replaces itself on hover
    When I double-click the "Swap twice" link
    Then I should see "double-clicked"

  Scenario: A right-click on a link that replaces itself on hover
    When I right-click the "Swap right" link
    Then I should see "right-clicked"

  Scenario: A hover over a link that replaces itself on hover
    When I hover over the "Swap hover" link
    Then I should see "hovered"

  Scenario: A link redrawn before the click reaches it
    When I click the "Ticker" link
    Then I should see "ticked"
